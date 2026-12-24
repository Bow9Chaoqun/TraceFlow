(() => {
  'use strict';

  if (globalThis.__traceCutContentLoaded) return;
  globalThis.__traceCutContentLoaded = true;

  const BADGE_ID = 'traceflow-date-badge';
  const COLLECTED_KEY = 'collected_items';
  const AUTO_COLLECT_KEY = 'auto_collect_enabled';
  const idCache = new Map();
  const mediaCache = new Map();
  const metaPlayCounts = new Map();
  const metaPlayAliases = new Map();
  const metaPlayScripts = new WeakMap();
  const metaPlayNumber = new Intl.NumberFormat('zh-CN');
  const metaCardBadges = new Map();
  const fetchedFallbackUrls = new Set();
  const recordedUrls = new Set();
  const recordingUrls = new Set();

  let lastUrl = location.href;
  let lastTikTokId = null;
  let lastXId = null;
  let lastDouyinId = null;
  let lastKuaishouId = null;
  let lastResult = null;
  let dismissedForUrl = null;
  let scanTimer = null;
  let collectedCount = null;
  let autoCollectEnabled = true;
  let isDownloading = false;
  let pendingRenderResult = null;

  (async () => {
    try {
      const data = await chrome.storage?.local?.get([AUTO_COLLECT_KEY, COLLECTED_KEY]);
      collectedCount = data?.[COLLECTED_KEY]?.length || 0;
      autoCollectEnabled = data?.[AUTO_COLLECT_KEY] !== false;
      if (lastResult) renderBadge(lastResult);
    } catch {
      // Ignore
    }
  })();

  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[COLLECTED_KEY]) {
      collectedCount = changes[COLLECTED_KEY].newValue?.length || 0;
      if (!collectedCount) {
        // After clearing, revisited works can be collected again; the open one stays cleared.
        recordedUrls.clear();
        if (lastResult) recordedUrls.add(FBIGParser.canonicalizePostUrl(lastResult.url));
      }
      if (lastResult) renderBadge(lastResult);
    }
    if (changes[AUTO_COLLECT_KEY]) {
      autoCollectEnabled = changes[AUTO_COLLECT_KEY].newValue !== false;
      if (lastResult) {
        renderBadge(lastResult);
        if (autoCollectEnabled) recordResult(lastResult);
      }
    }
  });

  function detectActiveDouyinContext() {
    const directId = FBIGParser.extractTargetId(location.href);
    if (directId) {
      return {
        id: directId,
        url: location.href.includes('modal_id=')
          ? `https://www.douyin.com/video/${directId}`
          : location.href
      };
    }
    const vidEls = document.querySelectorAll('[data-e2e-vid], [data-e2e="feed-active-video"]');
    const activeEl = findMostVisibleElement(vidEls);
    if (activeEl) {
      const vid =
        activeEl.getAttribute('data-e2e-vid') ||
        activeEl.closest('[data-e2e-vid]')?.getAttribute('data-e2e-vid') ||
        activeEl.querySelector?.('[data-e2e-vid]')?.getAttribute('data-e2e-vid');
      if (vid && /^\d{15,22}$/.test(vid)) {
        return { id: vid, url: `https://www.douyin.com/video/${vid}` };
      }
    }
    const visibleVideo = findMostVisibleElement(document.querySelectorAll('video'));
    if (visibleVideo) {
      const container = visibleVideo.closest('[data-e2e-vid]');
      const vid = container?.getAttribute('data-e2e-vid');
      if (vid && /^\d{15,22}$/.test(vid)) {
        return { id: vid, url: `https://www.douyin.com/video/${vid}` };
      }
    }
    return null;
  }

  function detectActiveKuaishouContext() {
    const directId = FBIGParser.extractTargetId(location.href);
    if (directId) {
      return { id: directId, url: location.href };
    }
    const visibleLink = findMostVisibleElement(
      document.querySelectorAll('a[href*="/short-video/"], a[href*="/video/"]')
    );
    if (visibleLink?.href) {
      const kid = FBIGParser.extractTargetId(visibleLink.href);
      if (kid) return { id: kid, url: visibleLink.href };
    }
    return null;
  }

  function detectActiveXContext() {
    const directId = FBIGParser.extractTargetId(location.href);
    if (directId) {
      return { id: directId, url: location.href };
    }
    const visibleVideo = findMostVisibleElement(document.querySelectorAll('article video'));
    if (!visibleVideo) return null;
    const article = visibleVideo.closest('article');
    if (!article) return null;
    const statusLink =
      article.querySelector('a[href*="/status/"] time')?.closest('a') ||
      article.querySelector('a[href*="/status/"]');
    if (statusLink?.href) {
      const xid = FBIGParser.extractTargetId(statusLink.href);
      if (xid) return { id: xid, url: statusLink.href };
    }
    return null;
  }

  function detectActiveTikTokContext() {
    const directId = FBIGParser.extractTargetId(location.href);
    if (directId) {
      return { id: directId, url: location.href };
    }
    const candidates = document.querySelectorAll(
      '[data-e2e="recommend-list-item-container"], article, video, [id^="xgwrapper-"], img[src*="photomode"], a[href*="/photo/"], a[href*="/video/"]'
    );
    const activeEl = findMostVisibleElement(candidates);
    if (!activeEl) return null;

    let node = activeEl;
    for (let depth = 0; depth < 9 && node; depth++) {
      if (typeof node.id === 'string') {
        const xm = node.id.match(/xgwrapper-\d+-(\d{18,21})/);
        if (xm) {
          const link = node.parentElement?.querySelector?.(`a[href*="/video/${xm[1]}"], a[href*="/photo/${xm[1]}"]`);
          return {
            id: xm[1],
            url: link?.href || `https://www.tiktok.com/video/${xm[1]}`
          };
        }
      }
      const wrapperChild = node.querySelector?.('[id^="xgwrapper-"]');
      if (wrapperChild?.id) {
        const xm = wrapperChild.id.match(/xgwrapper-\d+-(\d{18,21})/);
        if (xm) {
          const link = node.querySelector?.(`a[href*="/video/${xm[1]}"], a[href*="/photo/${xm[1]}"]`);
          return {
            id: xm[1],
            url: link?.href || `https://www.tiktok.com/video/${xm[1]}`
          };
        }
      }
      const aTag = node.querySelector?.('a[href*="/photo/"], a[href*="/video/"]');
      if (aTag?.href) {
        const aid = FBIGParser.extractTargetId(aTag.href);
        if (aid) return { id: aid, url: aTag.href };
      }
      node = node.parentElement;
    }
    return null;
  }

  async function recordResult(result) {
    if (!chrome.runtime?.id) return;
    const canonUrl = FBIGParser.canonicalizePostUrl(result?.url || '');
    if (!autoCollectEnabled || !result || !canonUrl || recordedUrls.has(canonUrl) || recordingUrls.has(canonUrl)) return;
    if (!FBIGParser.extractTargetId(result.url) && !result.url.includes('fb.watch')) return;
    recordingUrls.add(canonUrl);
    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'RECORD_COLLECTED',
        result: { ...result, url: FBIGParser.savedUrl(result.url), title: document.title }
      });
      if (resp?.ok) {
        if (resp.saved) recordedUrls.add(canonUrl);
        if (typeof resp.autoCollectEnabled === 'boolean') {
          autoCollectEnabled = resp.autoCollectEnabled;
        }
        if (lastResult && FBIGParser.canonicalizePostUrl(lastResult.url) === canonUrl) {
          renderBadge(lastResult);
        }
      }
    } catch {
      // Ignore if extension context invalidated
    } finally {
      recordingUrls.delete(canonUrl);
    }
  }

  function indexPayload(text) {
    if (!text) return false;
    let changed = false;

    const platform = FBIGParser.detectPlatform(location.href);
    const localMedia = FBIGParser.usesLocalMedia(platform);
    const meta = platform === 'instagram' || platform === 'facebook';
    const id = meta && FBIGParser.extractTargetId(location.href);
    if (meta) {
      const dates = platform === 'facebook' ? FBIGParser.facebookWorkDates(text) : FBIGParser.instagramWorkDates(text);
      for (const [workId, stamp] of dates) {
        if (idCache.has(workId)) continue;
        idCache.set(workId, FBIGParser.formatDateResult(stamp, '作品发布时间 (ID匹配)'));
        changed = true;
      }
    }
    const structured = FBIGParser.extractStructuredTikTokItems(text);
    for (const item of structured) {
      const instagramWorkDate = platform === 'instagram' && item.dateResult?.source === 'taken_at (JSON)';
      if ((!meta || instagramWorkDate) && item.dateResult && !idCache.has(item.id)) {
        idCache.set(item.id, item.dateResult);
        changed = true;
      }
      if (!item.mediaType) continue;
      if (localMedia) {
        if (platform === 'douyin' && item.mediaType === 'images' && item.imageUrls?.length) {
          mediaCache.set(item.id, { mediaType: 'images', imageUrls: item.imageUrls, workTitle: item.workTitle });
        }
        continue;
      }
      const prev = mediaCache.get(item.id);
      if (!prev || item.mediaType === 'images' || (item.isHd && !prev.isHd)) {
        mediaCache.set(item.id, {
          mediaType: item.mediaType,
          videoUrl: item.videoUrl,
          imageUrls: item.imageUrls,
          isHd: true
        });
        changed = true;
      }
    }

    const pairs = meta ? [] : FBIGParser.extractAllIdTimestamps(text);
    for (const { id, result } of pairs) {
      if (!idCache.has(id)) {
        idCache.set(id, result);
        changed = true;
      }
    }

    if (localMedia) return changed;
    const mediaItems = FBIGParser.extractAllVideoUrls(text);
    for (const { id, mediaType, videoUrl, imageUrls, isHd } of mediaItems) {
      const existing = mediaCache.get(id);
      if (existing?.mediaType === 'images') continue;
      if (!existing || mediaType === 'images' || (isHd && !existing.isHd)) {
        mediaCache.set(id, {
          mediaType: mediaType || 'video',
          videoUrl: videoUrl || null,
          imageUrls: imageUrls || null,
          isHd: Boolean(isHd)
        });
        changed = true;
      }
    }
    return changed;
  }

  function indexMetaPlayCounts(text, platform, replaceEqual = true) {
    let changed = false;
    for (const [id, entry, postId] of FBIGParser.metaVideoPlayCounts(text, platform)) {
      if (postId && metaPlayAliases.get(postId) !== id) {
        metaPlayAliases.set(postId, id);
        changed = true;
      }
      if (!entry) continue;
      const previous = metaPlayCounts.get(id);
      if (previous && previous.priority >= entry.priority &&
          (previous.priority > entry.priority || !replaceEqual || previous.count === entry.count)) continue;
      metaPlayCounts.set(id, entry);
      changed = true;
    }
    return changed;
  }

  function formatMetaPlayCount(id) {
    const count = metaPlayCounts.get(metaPlayAliases.get(id) || id)?.count;
    if (count == null) return '';
    const value = typeof count === 'number' ? metaPlayNumber.format(count) : count;
    return chrome.i18n?.getMessage('metaPlayCount', [String(value)]) || `播放量 ${value}`;
  }

  const metaPlatform = FBIGParser.detectPlatform(location.href);
  const supportsMetaPlayCounts = metaPlatform === 'facebook' || metaPlatform === 'instagram';
  const metaCardLinks = metaPlatform === 'instagram'
    ? 'a[href*="/reel/"], a[href*="/reels/"], a[href*="/p/"], a[href*="/tv/"]'
    : 'a[href*="/reel/"], a[href*="/reels/"], a[href*="/videos/"], a[href*="/posts/"], a[href*="watch?"], a[href*="v="]';
  let metaCardFrame = null;
  let metaCardStyle;

  function scheduleMetaCards() {
    if (metaCardFrame !== null) return;
    metaCardFrame = requestAnimationFrame(() => {
      metaCardFrame = null;
      if (!chrome.runtime?.id || (!metaPlayCounts.size && !idCache.size)) return;
      const cards = new Map();
      const staticAnchors = new Set();
      for (const link of document.querySelectorAll(metaCardLinks)) {
        if (FBIGParser.detectPlatform(link.href) !== metaPlatform) continue;
        const linkId = FBIGParser.extractTargetId(link.href);
        const id = metaPlayAliases.get(linkId) || linkId;
        if (!id) continue;
        // Meta also renders Reel previews as CSS backgrounds, with no img/video element.
        const thumbnail = link.querySelector('img, video, [role="img"], [style*="background-image"]') ||
          (getComputedStyle(link).backgroundImage !== 'none' ? link :
            Array.from(link.children).find(child => !child.classList.contains('traceflow-work-meta') && getComputedStyle(child).backgroundImage !== 'none'));
        const article = link.closest('article, [role="article"]');
        const card = thumbnail ? link : article?.querySelector('video') ? article : null;
        if (card) {
          if (card.tagName === 'A' && getComputedStyle(card).position === 'static') staticAnchors.add(card);
          // A feed container with several linked videos cannot identify which one is playing.
          cards.set(card, cards.has(card) && cards.get(card) !== id ? null : id);
        }
      }
      for (const [card, badge] of metaCardBadges) {
        const id = cards.get(card);
        if (id && (formatMetaPlayCount(id) || idCache.get(id))) continue;
        badge.remove();
        card.removeAttribute('data-traceflow-meta-anchor');
        metaCardBadges.delete(card);
      }
      for (const [card, id] of cards) {
        const label = formatMetaPlayCount(id);
        const published = idCache.get(id);
        if (!id || (!label && !published)) continue;
        let badge = metaCardBadges.get(card);
        if (!badge) {
          if (!metaCardStyle) {
            metaCardStyle = document.createElement('style');
            metaCardStyle.textContent = `
              [data-traceflow-meta-anchor] { position: relative; }
              .traceflow-work-meta {
                display: inline-flex; flex-direction: column; gap: 2px; pointer-events: none; max-width: calc(100% - 12px); box-sizing: border-box;
                background: rgba(18, 22, 29, .9); color: white; border-radius: 4px;
                padding: 3px 6px; font: 600 12px/1.4 system-ui, sans-serif;
              }
              .traceflow-work-meta > * {
                display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
              }
              a > .traceflow-work-meta { position: absolute; top: 6px; left: 6px; z-index: 2; }
            `;
            document.head.append(metaCardStyle);
          }
          badge = document.createElement('span');
          badge.className = 'traceflow-work-meta';
          if (staticAnchors.has(card)) {
            card.setAttribute('data-traceflow-meta-anchor', '');
          }
          card.prepend(badge);
          metaCardBadges.set(card, badge);
        } else if (badge.parentElement !== card) {
          card.prepend(badge);
        }
        const fingerprint = JSON.stringify([published?.unix ?? null, label]);
        if (badge.dataset.metadata !== fingerprint) {
          const rows = [];
          if (published) {
            const time = document.createElement('time');
            time.dateTime = published.iso;
            time.title = published.dateTimeStr;
            time.textContent = chrome.i18n?.getMessage('metaPublished', [published.dateStr]) || `发布于 ${published.dateStr}`;
            rows.push(time);
          }
          const plays = document.createElement('span');
          plays.textContent = label || chrome.i18n?.getMessage('metaViewsUnavailable') || '播放量未提供';
          rows.push(plays);
          badge.replaceChildren(...rows);
          badge.dataset.metadata = fingerprint;
          badge.title = [published?.dateTimeStr, plays.textContent].filter(Boolean).join(' · ');
        }
      }
    });
  }

  if (supportsMetaPlayCounts) {
    const observer = new MutationObserver(records => {
      if (!chrome.runtime?.id) {
        observer.disconnect();
        return;
      }
      const hasNode = (nodes, selector) => Array.from(nodes).some(node =>
        node.nodeType === 1 && (node.matches(selector) || node.querySelector(selector)));
      if (records.some(record => record.type === 'attributes' ||
        hasNode(record.addedNodes, 'a, img, video') || hasNode(record.removedNodes, 'a, img, video'))) {
        scheduleMetaCards();
      }
      if (records.some(record => record.target.nodeName === 'SCRIPT' || hasNode(record.addedNodes, 'script'))) {
        scheduleScan();
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
  }

  function extractDomPhotoUrls() {
    const imgs = document.querySelectorAll('img[src*="photomode"], [class*="Photo"] img[src^="http"]');
    if (imgs.length === 0) return [];
    const seen = new Set();
    const urls = [];
    for (const img of imgs) {
      if (img.closest('[class*="duplicate"]')) continue;
      const src = img.currentSrc || img.src;
      if (!src || !/^https?:\/\//i.test(src)) continue;
      const baseKey = src.split('?')[0];
      if (!seen.has(baseKey)) {
        seen.add(baseKey);
        urls.push(src);
      }
    }
    return urls;
  }

  async function queryKuaishouGraphql(photoId) {
    if (!photoId) return null;
    try {
      const resp = await fetch('https://www.kuaishou.com/graphql', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          operationName: 'visionVideoDetail',
          variables: { photoId, page: 'detail' },
          query:
            'query visionVideoDetail($photoId: String, $type: String, $page: String) { visionVideoDetail(photoId: $photoId, type: $type, page: $page) { photo { id caption timestamp photoUrl photoH265Url manifest { adaptationSet { representation { id url bitrate height } } } } } }'
        })
      });
      if (resp.ok) {
        const text = await resp.text();
        indexPayload(text);
        return text;
      }
    } catch {
      // Ignore
    }
    return null;
  }

  async function resolveMediaForCurrentPage(overrideId) {
    const platform = FBIGParser.detectPlatform(location.href);
    const tkCtx = platform === 'tiktok' ? detectActiveTikTokContext() : null;
    const dyCtx = platform === 'douyin' ? detectActiveDouyinContext() : null;
    const ksCtx = platform === 'kuaishou' ? detectActiveKuaishouContext() : null;
    const xCtx = platform === 'x' ? detectActiveXContext() : null;
    const url = tkCtx?.url || dyCtx?.url || ksCtx?.url || xCtx?.url || location.href;
    const targetId =
      overrideId || tkCtx?.id || dyCtx?.id || ksCtx?.id || xCtx?.id || FBIGParser.extractTargetId(url);

    if (platform === 'facebook' && /^\d+$/.test(targetId) && /^\/reels?\//.test(new URL(url).pathname)) {
      if (!facebookWatchMedia.has(targetId)) await lookupFacebookWatch(url, targetId);
      if (facebookWatchMedia.has(targetId)) return facebookWatchMedia.get(targetId);
    }

    if (targetId && mediaCache.has(targetId)) {
      return mediaCache.get(targetId);
    }

    const combined = scanInitialScripts();
    if (targetId && mediaCache.has(targetId)) {
      return mediaCache.get(targetId);
    }
    const fromScripts = FBIGParser.extractMediaFromHtml(combined, url);
    if (fromScripts) {
      if (targetId) mediaCache.set(targetId, { ...fromScripts, isHd: true });
      return fromScripts;
    }

    // X / Twitter fallback: query public syndication endpoint for highest-bitrate MP4 / orig photos
    if (platform === 'x' && targetId) {
      try {
        const synResp = await fetch(
          `https://cdn.syndication.twimg.com/tweet-result?id=${encodeURIComponent(targetId)}&token=x`,
          { credentials: 'omit' }
        );
        if (synResp.ok) {
          const synText = await synResp.text();
          indexPayload(synText);
          if (mediaCache.has(targetId)) {
            return mediaCache.get(targetId);
          }
          const synMedia = FBIGParser.extractMediaFromHtml(synText, url);
          if (synMedia) return synMedia;
        }
      } catch {
        // Ignore and check DOM photos below
      }
      // Replies on the same page have their own photos; read only this post.
      const article = Array.from(document.querySelectorAll('article'))
        .find((el) => el.querySelector(`a[href*="/status/${targetId}"]`));
      const xPhotos = Array.from(article?.querySelectorAll('img[src*="pbs.twimg.com/media/"]') || [])
        .map((img) => {
          try {
            const u = new URL(img.src);
            u.searchParams.set('name', 'orig');
            return u.toString();
          } catch {
            return img.src;
          }
        })
        .filter((v, i, arr) => v && arr.indexOf(v) === i);
      if (xPhotos.length > 0 && !article.querySelector('video')) {
        return { mediaType: 'images', imageUrls: xPhotos, videoUrl: null };
      }
    }

    // DOM fallback: check Instagram photo/carousel post if no video element inside article
    if (platform === 'instagram' && !document.querySelector('article video, main video')) {
      const igImgs = Array.from(document.querySelectorAll('article img[srcset], main article img[src^="https://"]'))
        .filter((img) => {
          const r = img.getBoundingClientRect();
          return (img.naturalWidth >= 250 || r.width >= 200) && !img.alt?.includes('头像');
        })
        .map((img) => {
          const srcset = img.getAttribute('srcset');
          if (srcset) {
            const parts = srcset
              .split(',')
              .map((s) => s.trim().split(/\s+/))
              .filter((p) => p[0]);
            if (parts.length > 0) return parts[parts.length - 1][0];
          }
          return img.currentSrc || img.src;
        })
        .filter((v, i, arr) => v && /^https?:\/\//i.test(v) && arr.indexOf(v) === i);
      if (igImgs.length > 0) {
        return { mediaType: 'images', imageUrls: igImgs, videoUrl: null };
      }
    }

    // DOM fallback: check TikTok photo carousel first if /photo/ URL or photomode imgs present
    if (platform === 'tiktok') {
      const domPhotos = extractDomPhotoUrls();
      if (domPhotos.length > 0 && (url.includes('/photo/') || !document.querySelector('video'))) {
        return { mediaType: 'images', imageUrls: domPhotos, videoUrl: null };
      }
    }

    // DOM video element (on TikTok web, <video> stream is watermark-free)
    const videoEl = findMostVisibleElement(document.querySelectorAll('video'));
    const domSrc = videoEl?.currentSrc || videoEl?.src || '';
    if (/^https?:\/\//i.test(domSrc)) {
      return { mediaType: 'video', videoUrl: domSrc, imageUrls: null };
    }
    const sourceEl = videoEl?.querySelector?.('source[src^="http"]');
    if (sourceEl?.src) {
      return { mediaType: 'video', videoUrl: sourceEl.src, imageUrls: null };
    }

    try {
      const resp = await fetch(url, { credentials: 'include' });
      if (resp.ok) {
        const html = await resp.text();
        indexPayload(html);
        if (targetId && mediaCache.has(targetId)) {
          return mediaCache.get(targetId);
        }
        const fetchedMedia = FBIGParser.extractMediaFromHtml(html, url);
        if (fetchedMedia) return fetchedMedia;
      }
    } catch {
      // Ignore
    }
    return null;
  }

  function findMostVisibleElement(elements) {
    const vh = window.innerHeight || document.documentElement.clientHeight;
    const centerY = vh / 2;
    let bestEl = null;
    let bestDist = Infinity;

    for (const el of elements) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      // Prefer elements actually inside or overlapping the viewport
      if (rect.bottom < 0 || rect.top > vh) continue;
      const elCenter = (rect.top + rect.bottom) / 2;
      const dist = Math.abs(elCenter - centerY);
      if (dist < bestDist) {
        bestDist = dist;
        bestEl = el;
      }
    }
    return bestEl;
  }

  function scanInitialScripts() {
    const scripts = document.querySelectorAll(
      'script[type="application/json"], script[type="application/ld+json"], script:not([src])'
    );
    let combined = '';
    for (const s of scripts) {
      const txt = s.textContent;
      if (!txt) continue;
      if (
        s.id === 'RENDER_DATA' ||
        txt.includes('creation_time') ||
        txt.includes('publish_time') ||
        txt.includes('taken_at') ||
        txt.includes('createTime') ||
        txt.includes('create_time') ||
        txt.includes('playAddr') ||
        txt.includes('play_addr') ||
        txt.includes('imagePost') ||
        txt.includes('image_post_info') ||
        txt.includes('noteDetailMap') ||
        txt.includes('__INITIAL_STATE__') ||
        txt.includes('visionVideoDetail') ||
        txt.includes('__APOLLO_STATE__') ||
        txt.includes('uploadDate') ||
        txt.includes('datePublished')
      ) {
        combined += txt + '\n';
        indexPayload(txt);
      }
    }
    return combined;
  }

  // Without a work ID, the first date in the page is only meaningful on an unresolved share link.
  function isUnresolvedShare(url) {
    return FBIGParser.detectPlatform(url) === 'facebook' && /^\/share\//.test(new URL(url).pathname);
  }

  function extractForCurrentUrl() {
    let url = location.href;
    const platform = FBIGParser.detectPlatform(url);
    if (!platform) return null;

    let targetId = FBIGParser.extractTargetId(url);
    if (platform === 'tiktok' && !targetId) {
      const tkCtx = detectActiveTikTokContext();
      if (tkCtx) {
        targetId = tkCtx.id;
        url = tkCtx.url;
      }
    }
    if (platform === 'douyin' && !targetId) {
      const dyCtx = detectActiveDouyinContext();
      if (dyCtx) {
        targetId = dyCtx.id;
        url = dyCtx.url;
      }
    }
    if (platform === 'kuaishou' && !targetId) {
      const ksCtx = detectActiveKuaishouContext();
      if (ksCtx) {
        targetId = ksCtx.id;
        url = ksCtx.url;
      }
    }
    if (platform === 'x' && !targetId) {
      const xCtx = detectActiveXContext();
      if (xCtx) {
        targetId = xCtx.id;
        url = xCtx.url;
      }
    }

    if (!targetId && !isUnresolvedShare(url)) return null;

    // 1. Check real-time ID cache (populated from network-hook & scripts)
    if (targetId && idCache.has(targetId)) {
      const cached = idCache.get(targetId);
      return { ...cached, url, platform, targetId };
    }

    // 1b. TikTok & Douyin: check initial scripts first, then Snowflake ID exact calculation
    if ((platform === 'tiktok' || platform === 'douyin') && targetId) {
      scanInitialScripts();
      if (idCache.has(targetId)) {
        return { ...idCache.get(targetId), url, platform, targetId };
      }
      const snowUnix = FBIGParser.extractTikTokSnowflakeUnix(targetId);
      if (snowUnix) {
        const srcName = platform === 'douyin' ? '抖音视频ID解析' : 'TikTok视频ID解析';
        const res = FBIGParser.formatDateResult(snowUnix, srcName, { url, platform, targetId });
        if (res) {
          idCache.set(targetId, res);
          return res;
        }
      }
    }

    // 1d. Xiaohongshu: check initial state / ObjectId exact timestamp calculation
    if (platform === 'xiaohongshu' && targetId) {
      scanInitialScripts();
      if (idCache.has(targetId)) {
        return { ...idCache.get(targetId), url, platform, targetId };
      }
      const xhsUnix = FBIGParser.extractXhsObjectIdUnix(targetId);
      if (xhsUnix) {
        const res = FBIGParser.formatDateResult(xhsUnix, '小红书笔记ID解析', { url, platform, targetId });
        if (res) {
          idCache.set(targetId, res);
          return res;
        }
      }
    }

    // 1c. X / Twitter: check tweet <time datetime="..."> or Snowflake ID exact calculation
    if (platform === 'x' && targetId) {
      const linkTime = document.querySelector(`a[href*="/status/${targetId}"] time[datetime]`);
      if (linkTime) {
        const unix = FBIGParser.parseIsoToUnix(linkTime.getAttribute('datetime'));
        if (unix) {
          const res = FBIGParser.formatDateResult(unix, '页面 <time> 标签', { url, platform, targetId });
          if (res) {
            idCache.set(targetId, res);
            return res;
          }
        }
      }
      const xUnix = FBIGParser.extractTwitterSnowflakeUnix(targetId);
      if (xUnix) {
        const res = FBIGParser.formatDateResult(xUnix, 'X推文ID解析', { url, platform, targetId });
        if (res) {
          idCache.set(targetId, res);
          return res;
        }
      }
    }

    // 4. Index inline <script> payloads and check targetId again
    const combined = scanInitialScripts();
    if (targetId && idCache.has(targetId)) {
      const cached = idCache.get(targetId);
      return { ...cached, url, platform };
    }

    if (combined) {
      const parsed = FBIGParser.extractFromHtml(combined, url);
      // Only use generic script match if we don't have a specific targetId mismatch
      if (parsed && (!targetId || parsed.source.includes('ID匹配'))) {
        if (targetId) idCache.set(targetId, parsed);
        return { ...parsed, url, platform };
      }
    }

    // 5. Fallback: meta tags (only reliable on initial page load when no targetId mismatch)
    if (!targetId) {
      const metaTags = document.head?.querySelectorAll(
        'meta[property="article:published_time"], meta[property="video:release_date"], meta[property="og:updated_time"]'
      );
      if (metaTags) {
        for (const m of metaTags) {
          const unix = FBIGParser.parseIsoToUnix(m.getAttribute('content'));
          if (unix) {
            return FBIGParser.formatDateResult(unix, 'meta 标签', { url, platform });
          }
        }
      }
    }

    // Fallback: Kuaishou GraphQL query when opening /short-video/<id> directly
    if (platform === 'kuaishou' && targetId && !fetchedFallbackUrls.has(`ks:${targetId}`)) {
      fetchedFallbackUrls.add(`ks:${targetId}`);
      (async () => {
        await queryKuaishouGraphql(targetId);
        if (idCache.has(targetId)) {
          scheduleScan(50);
        }
      })();
    }

    return null;
  }

  const facebookWatchRequests = new Map();
  const facebookWatchMedia = new Map();

  function lookupFacebookWatch(url, id) {
    if (facebookWatchRequests.has(id)) return facebookWatchRequests.get(id);
    const request = (async () => {
      const watchUrl = new URL('/watch/', url);
      watchUrl.searchParams.set('v', id);
      const response = await fetch(watchUrl, {
        credentials: 'omit',
        headers: { Accept: 'text/html,application/xhtml+xml' },
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) return null;
      const html = await response.text();
      if (indexMetaPlayCounts(html, 'facebook', false)) scheduleScan(150);
      // A Watch page can also include recommendations. Use only this video's URLs.
      const scripts = new DOMParser().parseFromString(html, 'text/html').querySelectorAll('script[type="application/json"]');
      let sd;
      let hd;
      for (const script of scripts) {
        if (!script.textContent.includes(id) || !script.textContent.includes('browser_native_')) continue;
        let root;
        try { root = JSON.parse(script.textContent); } catch { continue; }
        const stack = [root];
        while (stack.length) {
          const node = stack.pop();
          if (!node || typeof node !== 'object') continue;
          if (String(node.id) === id) {
            const fields = node.videoDeliveryLegacyFields || node;
            hd ||= fields.browser_native_hd_url;
            sd ||= fields.browser_native_sd_url;
          }
          for (const value of Object.values(node)) if (value && typeof value === 'object') stack.push(value);
        }
        if (hd) break;
      }
      const videoUrl = hd || sd;
      if (typeof videoUrl === 'string' && videoUrl.startsWith('https://')) {
        facebookWatchMedia.set(id, { mediaType: 'video', videoUrl, isHd: Boolean(hd) });
      }
      return FBIGParser.metaWorkDate(html, 'facebook', id);
    })().catch(() => null).finally(() => facebookWatchRequests.delete(id));
    facebookWatchRequests.set(id, request);
    return request;
  }

  async function fallbackFetchCurrentUrl(url) {
    if (fetchedFallbackUrls.has(url)) return;
    fetchedFallbackUrls.add(url);
    try {
      const platform = FBIGParser.detectPlatform(url);
      const targetId = FBIGParser.extractTargetId(url);
      const facebookReel = platform === 'facebook' && /^\d+$/.test(targetId) && /^\/reels?\//.test(new URL(url).pathname);
      let parsed = facebookReel ? await lookupFacebookWatch(url, targetId) : null;
      if (!parsed) {
        const resp = await fetch(url, { credentials: 'include' }).catch(() => null);
        const html = resp?.ok ? await resp.text() : '';
        if (location.href !== url && platform !== 'facebook' && platform !== 'instagram') return;
        if (location.href === url) {
          indexPayload(html);
          if (supportsMetaPlayCounts && indexMetaPlayCounts(html, platform, false)) scheduleScan(150);
        }
        if (targetId || isUnresolvedShare(url)) parsed = FBIGParser.extractFromHtml(html, url);
      }
      if (parsed && targetId) idCache.set(targetId, parsed);
      if (parsed && location.href === url) {
        lastResult = { ...parsed, url, platform };
        renderBadge(lastResult);
        recordResult(lastResult);
      }
    } catch {
      // Ignore network errors
    } finally {
      if (['facebook', 'instagram'].includes(FBIGParser.detectPlatform(url)) && location.href !== url) {
        fetchedFallbackUrls.delete(url);
      }
    }
  }

  async function fetchMediaBlob(url) {
    for (const credentials of ['include', 'omit']) {
      try {
        const response = await fetch(url, { credentials });
        if (response.ok) return await response.blob();
      } catch {
        // A CDN with wildcard CORS may only allow requests without credentials.
      }
    }
    return null;
  }

  async function convertWebpBlobToJpeg(blob) {
    if (!blob || blob.type !== 'image/webp') return blob;
    try {
      const bmp = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = bmp.width;
      canvas.height = bmp.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bmp, 0, 0);
      bmp.close?.();
      const jpgBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.96));
      return jpgBlob || blob;
    } catch {
      return blob;
    }
  }

  function triggerBlobDownload(blob, filename) {
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 20000);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function getDownloadButtonLabel(result) {
    if (FBIGParser.usesLocalMedia(result?.platform)) return '下载作品';
    const tid = result?.targetId || FBIGParser.extractTargetId(result?.url || location.href);
    const cached = tid ? mediaCache.get(String(tid)) : null;
    if (cached?.mediaType === 'images' && cached.imageUrls?.length) {
      return `下载图文 (${cached.imageUrls.length}张)`;
    }
    if ((result?.url || location.href).includes('/photo/')) {
      return '下载图文';
    }
    return '下载无水印原片';
  }

  function removeBadge() {
    const existing = document.getElementById(BADGE_ID);
    if (existing) existing.remove();
  }

  let activeDownloadProgress;
  chrome.runtime.onMessage.addListener(message => {
    if (message?.type === 'DOWNLOAD_PROGRESS' && activeDownloadProgress?.id === message.progressId) {
      activeDownloadProgress.update?.(message.percent);
    }
  });

  async function executePageDownload(result, onProgress) {
    const progressId = onProgress ? crypto.randomUUID() : undefined;
    if (onProgress) activeDownloadProgress = {id:progressId, update:onProgress};
    const sendDownload = message => chrome.runtime.sendMessage({...message, progressId});
    if (FBIGParser.usesLocalMedia(result.platform)) {
      const id = result.targetId || FBIGParser.extractTargetId(result.url || location.href);
      const url = result.platform === 'douyin' && id ? `https://www.douyin.com/video/${id}` : result.url || location.href;
      return sendDownload({ type: 'DOWNLOAD_LOCAL_WORK', url, published: result.unix });
    }
    const targetId = result.targetId || FBIGParser.extractTargetId(result.url || location.href) || Date.now();
    if (result.platform === 'tiktok' && !result.url?.includes('/photo/') &&
        mediaCache.get(String(targetId))?.mediaType !== 'images') {
      const videoUrl = mediaCache.get(String(targetId))?.videoUrl || result.videoUrl;
      const outcome = await sendDownload({type:'DOWNLOAD_TIKTOK_WORK', url:result.url || location.href, videoUrl});
      return {ok:outcome?.ok,label:onProgress ? outcome?.label || '失败' : outcome?.error || getDownloadButtonLabel(result)};
    }
    const media = await resolveMediaForCurrentPage(String(targetId));
    const platMap = {
      instagram: 'ig',
      tiktok: 'tk',
      x: 'x',
      facebook: 'fb'
    };
    const plat = platMap[result.platform] || 'media';

    if (media?.mediaType === 'images' && Array.isArray(media.imageUrls) && media.imageUrls.length > 0) {
      const total = media.imageUrls.length;
      let okCount = 0;
      // Each confirmed file advances the gallery as a whole.
      if (onProgress) activeDownloadProgress.update = null;
      for (let i = 0; i < total; i++) {
        const imgUrl = media.imageUrls[i];
        const idxStr = String(i + 1).padStart(2, '0');
        // Let the browser stream X videos instead of holding each whole file in the page.
        let rawBlob = result.platform === 'x' && FBIGParser.imageUrlExtension(imgUrl) === 'mp4' ? null : await fetchMediaBlob(imgUrl);
        if (rawBlob) {
          rawBlob = await convertWebpBlobToJpeg(rawBlob);
          const ext = FBIGParser.mediaFileExtension(new Uint8Array(await rawBlob.slice(0,64).arrayBuffer()));
          // Instagram carousels can mix photos and videos.
          if (!ext || (ext === 'mp4' && result.platform !== 'instagram')) return {ok:false, label:`第 ${i + 1} 张未返回有效图片`};
          const filename = `${plat}-${result.ymd}-${targetId}-${idxStr}.${ext}`;
          if (onProgress) {
            const url = URL.createObjectURL(rawBlob);
            try {
              const saved = await sendDownload({type:'DOWNLOAD_PAGE_BLOB', url, filename});
              if (!saved?.ok) return {ok:false, label:saved?.label || '失败'};
            } finally {
              URL.revokeObjectURL(url);
            }
          } else {
            triggerBlobDownload(rawBlob, filename);
          }
          okCount++;
        } else {
          const ext = FBIGParser.imageUrlExtension(imgUrl);
          const resp = await sendDownload({
            type: 'DOWNLOAD_VIDEO',
            url: imgUrl,
            filename: `${plat}-${result.ymd}-${targetId}-${idxStr}` + (ext ? '.' + ext : '')
          });
          if (resp?.ok) okCount++;
          else if (onProgress) return {ok:false, label:resp?.label || '失败'};
        }
        onProgress?.(okCount === total ? 100 : Math.min(99, Math.round(okCount / total * 100)));
        if (i + 1 < total) await sleep(220);
      }
      return { ok: okCount > 0, label: okCount > 0 ? `已保存 ${okCount} 张` : '失败' };
    }

    const videoUrl = media?.videoUrl;
    if (!videoUrl) {
      return { ok: false, label: '未找到源' };
    }

    const filename = `${plat}-${result.ymd}-${targetId}.mp4`;

    const resp = await sendDownload({
      type: 'DOWNLOAD_VIDEO',
      url: videoUrl,
      filename
    });
    return { ok: Boolean(resp?.ok), label: resp?.label || (resp?.ok ? '已开始' : '失败') };
  }

  function renderBadge(result) {
    const activeKey = FBIGParser.canonicalizePostUrl(result?.url || location.href);
    const playLabel = supportsMetaPlayCounts && formatMetaPlayCount(FBIGParser.extractTargetId(result?.url || location.href));
    if ((!result && !playLabel) || dismissedForUrl === activeKey) {
      removeBadge();
      return;
    }

    if (!FBIGParser.isVideoOrPostUrl(result?.url || location.href)) {
      removeBadge();
      return;
    }

    if (isDownloading && result) {
      pendingRenderResult = result;
      return;
    }

    let host = document.getElementById(BADGE_ID);
    let shadow = host?.shadowRoot;
    if (!host) {
      host = document.createElement('div');
      host.id = BADGE_ID;
      host.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483647;';
      shadow = host.attachShadow({ mode: 'open' });
      document.body.appendChild(host);
    }

    shadow.replaceChildren();

    const style = document.createElement('style');
    style.textContent = `
      .hud {
        position: relative;
        color-scheme: only light;
        background: rgba(255, 255, 255, 0.96);
        color: #1c1c1e;
        border: 1px solid rgba(0, 0, 0, 0.1);
        border-radius: 12px;
        padding: 9px 12px 10px 17px;
        font-family: "PingFang SC", "Hiragino Sans GB", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        box-shadow: 0 12px 28px rgba(0, 0, 0, 0.12);
        backdrop-filter: blur(12px);
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .top-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding-right: 20px;
        font-size: 11px;
        line-height: 1.2;
        color: #636366;
      }
      .meta-group {
        display: flex;
        align-items: center;
        gap: 7px;
        white-space: nowrap;
      }
      .sep {
        width: 1px;
        height: 10px;
        background: rgba(255, 255, 255, 0.15);
      }
      .archive-tag {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        color: #636366;
      }
      .rec-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: #007aff;
        flex-shrink: 0;
      }
      .rec-dot.is-paused {
        background: #636366;
        opacity: 0.6;
      }
      .main-bar {
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .timecode {
        font-family: "SF Mono", ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace;
        font-variant-numeric: tabular-nums;
        font-feature-settings: "tnum" 1;
        font-size: 15px;
        font-weight: 600;
        color: #1c1c1e;
        letter-spacing: -0.01em;
        white-space: nowrap;
        cursor: help;
      }
      .actions {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-left: auto;
      }
      button {
        font-family: inherit;
        font-size: 12px;
        font-weight: 600;
        border-radius: 6px;
        cursor: pointer;
        white-space: nowrap;
      }
      button:focus-visible {
        outline: 2px solid #007aff;
        outline-offset: 2px;
      }
      .ghost-btn {
        background: rgba(255, 255, 255, 0.06);
        color: #1c1c1e;
        border: 1px solid rgba(255, 255, 255, 0.15);
        padding: 4px 8px;
      }
      .ghost-btn:hover {
        background: rgba(255, 255, 255, 0.12);
      }
      .capture-btn {
        background: #1c1c1e;
        color: #ffffff;
        border: none;
        padding: 5px 10px;
      }
      .capture-btn:hover {
        background: #373739;
      }
      .capture-btn:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }
      .close-btn {
        position: absolute;
        top: 6px;
        right: 8px;
        width: 20px;
        height: 20px;
        display: grid;
        place-items: center;
        background: transparent;
        color: #7c8798;
        border: none;
        border-radius: 4px;
        font-size: 15px;
        line-height: 1;
        padding: 0;
      }
      .close-btn:hover {
        color: #1c1c1e;
        background: rgba(255, 255, 255, 0.08);
      }
    `;

    const hud = document.createElement('div');
    hud.className = 'hud';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'close-btn';
    closeBtn.textContent = '×';
    closeBtn.title = '关闭当前条浮窗';
    closeBtn.setAttribute('aria-label', result ? '关闭时间码浮窗' : '关闭播放量浮窗');
    closeBtn.addEventListener('click', () => {
      dismissedForUrl = activeKey;
      removeBadge();
    });

    const topBar = document.createElement('div');
    topBar.className = 'top-bar';

    const metaGroup = document.createElement('div');
    metaGroup.className = 'meta-group';

    if (playLabel) {
      const plays = document.createElement('span');
      plays.textContent = playLabel;
      metaGroup.append(plays);
    }
    topBar.appendChild(metaGroup);
    if (!result) {
      hud.append(topBar, closeBtn);
      shadow.append(style, hud);
      return;
    }
    if (playLabel) {
      const separator = document.createElement('span');
      separator.className = 'sep';
      metaGroup.append(separator);
    }

    const relLabel = document.createElement('span');
    relLabel.textContent = `${FBIGParser.formatRelativeTime(new Date(result.unix * 1000))}发布`;
    metaGroup.appendChild(relLabel);

    const sep1 = document.createElement('span');
    sep1.className = 'sep';
    const archiveTag = document.createElement('span');
    archiveTag.className = 'archive-tag';
    const recDot = document.createElement('span');
    recDot.className = autoCollectEnabled ? 'rec-dot' : 'rec-dot is-paused';
    const archiveTxt = document.createElement('span');
    archiveTxt.textContent = autoCollectEnabled
      ? typeof collectedCount === 'number'
        ? `已归档 ${collectedCount}`
        : '自动采集中'
      : '采集已暂停';
    archiveTag.append(recDot, archiveTxt);
    metaGroup.append(sep1, archiveTag);

    // Row 2: [2026-10-21 19:48:24 (tooltip has source)] [复制时间] [下载无水印原片]
    const mainBar = document.createElement('div');
    mainBar.className = 'main-bar';

    const dateLine = document.createElement('div');
    dateLine.className = 'timecode';
    dateLine.textContent = result.dateTimeStr;
    dateLine.title = `解析来源：${result.source}`;

    const actions = document.createElement('div');
    actions.className = 'actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'ghost-btn';
    copyBtn.textContent = '复制时间';
    copyBtn.title = `复制完整时间 ${result.dateTimeStr}`;
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(result.dateTimeStr);
        copyBtn.textContent = '已复制';
        setTimeout(() => {
          copyBtn.textContent = '复制时间';
        }, 1400);
      } catch {
        copyBtn.textContent = '失败';
      }
    });

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'capture-btn';
    dlBtn.textContent = getDownloadButtonLabel(result);
    dlBtn.addEventListener('click', async () => {
      isDownloading = true;
      pendingRenderResult = null;
      dlBtn.disabled = true;
      dlBtn.textContent = '0%';
      try {
        const outcome = await executePageDownload(result, (percent) => {
          dlBtn.textContent = percent + '%';
        });
        if (outcome?.ok) await sleep(200);
        dlBtn.textContent = outcome?.label || (outcome?.ok ? '已保存' : '失败');
      } catch {
        dlBtn.textContent = '失败';
      } finally {
        activeDownloadProgress = null;
      }
      setTimeout(() => {
        isDownloading = false;
        dlBtn.textContent = getDownloadButtonLabel(result);
        dlBtn.disabled = false;
        if (pendingRenderResult) {
          const next = pendingRenderResult;
          pendingRenderResult = null;
          renderBadge(next);
        }
      }, 1800);
    });

    actions.append(copyBtn, dlBtn);
    mainBar.append(dateLine, actions);
    hud.append(topBar, mainBar, closeBtn);
    shadow.append(style, hud);
  }

  function runScan() {
    const currentPlatform = FBIGParser.detectPlatform(location.href);
    if (supportsMetaPlayCounts) {
      for (const script of document.querySelectorAll('script[type="application/json"], script[type="application/ld+json"]')) {
        const text = script.textContent;
        if (metaPlayScripts.get(script) === text) continue;
        metaPlayScripts.set(script, text);
        indexMetaPlayCounts(text, currentPlatform, false);
        indexPayload(text);
      }
      scheduleMetaCards();
    }
    const currentTkId = currentPlatform === 'tiktok' ? detectActiveTikTokContext()?.id || null : null;
    const currentDyId = currentPlatform === 'douyin' ? detectActiveDouyinContext()?.id || null : null;
    const currentKsId = currentPlatform === 'kuaishou' ? detectActiveKuaishouContext()?.id || null : null;
    const currentXId = currentPlatform === 'x' ? detectActiveXContext()?.id || null : null;

    if (
      location.href !== lastUrl ||
      (currentPlatform === 'tiktok' && currentTkId !== lastTikTokId) ||
      (currentPlatform === 'douyin' && currentDyId !== lastDouyinId) ||
      (currentPlatform === 'kuaishou' && currentKsId !== lastKuaishouId) ||
      (currentPlatform === 'x' && currentXId !== lastXId)
    ) {
      lastUrl = location.href;
      lastTikTokId = currentTkId;
      lastDouyinId = currentDyId;
      lastKuaishouId = currentKsId;
      lastXId = currentXId;
      dismissedForUrl = null;
      lastResult = null;
      removeBadge();
    }

    const res = extractForCurrentUrl();
    if (res) {
      lastResult = res;
      renderBadge(res);
      recordResult(res);
    } else if (!FBIGParser.isVideoOrPostUrl(location.href)) {
      removeBadge();
    } else if (currentPlatform === 'facebook' || currentPlatform === 'instagram') {
      renderBadge(null);
      fallbackFetchCurrentUrl(location.href);
    } else {
      // If still not found on a video/reel page, trigger single-URL fetch fallback
      const currentUrl = location.href;
      setTimeout(() => {
        if (location.href === currentUrl && !lastResult) {
          fallbackFetchCurrentUrl(currentUrl);
        }
      }, 1200);
    }
  }

  function scheduleScan(delayMs = 300) {
    if (!chrome.runtime?.id) return;
    if (scanTimer && ['facebook', 'instagram'].includes(FBIGParser.detectPlatform(location.href))) return;
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      scanTimer = null;
      if (!chrome.runtime?.id) return;
      runScan();
    }, delayMs);
  }

  // Receive real-time GraphQL / API payloads from MAIN-world network-hook.js
  window.addEventListener('traceflow-network-payload', (e) => {
    const added = indexPayload(e.detail);
    const playsChanged = supportsMetaPlayCounts && indexMetaPlayCounts(e.detail, metaPlatform);
    if (added || playsChanged) {
      scheduleScan(150);
    }
  });
  // Flush any early payloads captured between document_start and document_idle
  window.dispatchEvent(new CustomEvent('traceflow-content-ready'));

  // Receive SPA pushState / replaceState URL changes
  function onNavigation() {
    if (!['facebook', 'instagram'].includes(FBIGParser.detectPlatform(location.href))) {
      scheduleScan(200);
      return;
    }
    if (location.href === lastUrl || !chrome.runtime?.id) return;
    clearTimeout(scanTimer);
    scanTimer = null;
    runScan();
  }
  window.addEventListener('traceflow-url-change', onNavigation);
  window.addEventListener('popstate', onNavigation);

  // Also check URL or active TikTok / X feed item changes periodically
  const pollTimer = setInterval(() => {
    if (!chrome.runtime?.id) {
      clearInterval(pollTimer);
      return;
    }
    if (location.href !== lastUrl) {
      scheduleScan(150);
      return;
    }
    const plat = FBIGParser.detectPlatform(location.href);
    if (plat === 'tiktok') {
      const tkId = detectActiveTikTokContext()?.id || null;
      if (tkId && tkId !== lastTikTokId) {
        scheduleScan(150);
      }
    } else if (plat === 'douyin') {
      const dyId = detectActiveDouyinContext()?.id || null;
      if (dyId && dyId !== lastDouyinId) {
        scheduleScan(150);
      }
    } else if (plat === 'kuaishou') {
      const ksId = detectActiveKuaishouContext()?.id || null;
      if (ksId && ksId !== lastKuaishouId) {
        scheduleScan(150);
      }
    } else if (plat === 'x') {
      const xId = detectActiveXContext()?.id || null;
      if (xId !== lastXId) {
        scheduleScan(150);
      }
    }
  }, 450);

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'GET_DOUYIN_GALLERY') {
      if (!mediaCache.has(message.id)) scanInitialScripts();
      const cached = mediaCache.get(message.id);
      const images = cached?.imageUrls;
      const video = cached?.videoUrl;
      sendResponse(images?.length || video ? { id: message.id, images, video, title: cached.workTitle, published: idCache.get(message.id)?.unix } : null);
      return false;
    }
    if (message?.type === 'GET_PROFILE_WORK') {
      const idFor = url => FBIGParser.extractTargetId(url) || new URL(url).searchParams.get('fbid') || new URL(url).searchParams.get('story_fbid');
      const expected = idFor(message.url);
      if (!expected || expected !== idFor(location.href) || FBIGParser.detectPlatform(location.href) !== FBIGParser.detectPlatform(message.url)) {
        sendResponse({ok:false});
        return false;
      }
      (async () => {
        const parsed = extractForCurrentUrl();
        const media = await resolveMediaForCurrentPage(expected);
        if ((!media?.imageUrls?.length && !media?.videoUrl) || idFor(location.href) !== expected) return {ok:false};
        return {ok:true, url:location.href, result:{...parsed,...media,title:document.title}};
      })().then(sendResponse, () => sendResponse({ok:false}));
      return true;
    }
    if (message?.type === 'GET_PAGE_DATE') {
      const res = extractForCurrentUrl() || lastResult;
      const targetId = res?.targetId || FBIGParser.extractTargetId(location.href);
      const cachedMedia = targetId ? mediaCache.get(String(targetId)) : null;
      const enriched = res
        ? {
            ...res,
            mediaType: cachedMedia?.mediaType || res.mediaType || 'video',
            videoUrl: res.videoUrl || cachedMedia?.videoUrl || null,
            imageUrls: res.imageUrls || cachedMedia?.imageUrls || null
          }
        : null;
      const activeWorkId = FBIGParser.detectPlatform(location.href) === 'tiktok' ? detectActiveTikTokContext()?.id : null;
      sendResponse({ ok: Boolean(enriched), result: enriched, url: location.href, activeWorkId });
      return false;
    }

    if (message?.type === 'TRIGGER_TAB_DOWNLOAD') {
      (async () => {
        const res = extractForCurrentUrl() || lastResult;
        if (!res) {
          sendResponse({ ok: false, label: '未找到源' });
          return;
        }
        const outcome = await executePageDownload(res);
        sendResponse(outcome);
      })();
      return true;
    }

    return false;
  });

  scheduleScan(400);
})();
