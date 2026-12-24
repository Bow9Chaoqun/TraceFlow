(() => {
  'use strict';

  if (globalThis.__traceCutContentLoaded) return;
  globalThis.__traceCutContentLoaded = true;

  const BADGE_ID = 'traceflow-date-badge';
  const COLLECTED_KEY = 'collected_items';
  const AUTO_COLLECT_KEY = 'auto_collect_enabled';
  const idCache = new Map();
  const workStatsById = new Map();
  const authors = new Map();
  const authorOfWork = new Map();
  const openAuthors = new Set();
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
    for (const [key, info, workId] of FBIGParser.workAuthors(text, platform)) {
      const known = authors.get(key);
      if (!known || Object.keys(info).some((field) => info[field] !== known[field])) {
        authors.set(key, { ...known, ...info });
        changed = true;
      }
      if (workId) authorOfWork.set(workId, key);
    }
    for (const [workId, next] of FBIGParser.workStats(text, platform)) {
      const known = workStatsById.get(workId) || {};
      for (const key of ['plays', 'likes', 'comments', 'title', 'cover']) {
        if (next[key] == null || next[key] === known[key]) continue;
        // An exact count beats the shortened one shown in lists.
        if (typeof known[key] === 'number' && typeof next[key] === 'string') continue;
        known[key] = next[key];
        changed = true;
      }
      workStatsById.set(workId, known);
    }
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
    if (platform === 'instagram') {
      for (const [id, author] of FBIGParser.instagramVideos(text)) {
        if (author || !instagramVideoAuthors.has(id)) instagramVideoAuthors.set(id, author);
      }
    }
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

  const metaPlatform = FBIGParser.detectPlatform(location.href);
  // Instagram splits a work's data over pages: play counts come only with the author's Reels page, and
  // publication times only with the posts grid or the work itself. Read what the cards on screen lack,
  // each page once and one at a time, and stop for good when Instagram pushes back.
  const instagramVideoAuthors = new Map();
  const facebookVideos = new Set();
  const instagramPages = new Map();
  const instagramQueue = [];
  const INSTAGRAM_DATES_KEY = 'instagram_dates';
  let instagramBusy = false;
  let instagramBlocked = false;

  function requestInstagramPage(path, first = false) {
    if (instagramBlocked || instagramPages.has(path) || instagramPages.size >= 80) return;
    instagramPages.set(path, 'waiting');
    if (first) instagramQueue.unshift(path); else instagramQueue.push(path);
    runInstagramQueue();
  }

  async function runInstagramQueue() {
    if (instagramBusy) return;
    instagramBusy = true;
    await instagramDatesLoaded;
    while (instagramQueue.length && !instagramBlocked && chrome.runtime?.id) {
      const path = instagramQueue.shift();
      const work = /^\/p\/([\w-]+)\/$/.exec(path)?.[1];
      const needed = !work || !idCache.has(work);
      if (needed) {
        try {
          // The data is embedded only when an HTML page is asked for.
          const response = await fetch(path, {
            credentials: 'include', headers: { Accept: 'text/html' }, signal: AbortSignal.timeout(15000)
          });
          if (response.status === 429 || /\/(?:accounts\/login|challenge|checkpoint)/.test(response.url)) instagramBlocked = true;
          else if (response.ok) {
            const html = await response.text();
            indexMetaPlayCounts(html, 'instagram', false);
            indexPayload(html);
            if (idCache.has(work)) rememberInstagramDate(work);
          }
        } catch { /* Offline or slow: the card keeps what it has. */ }
      }
      instagramPages.set(path, 'done');
      scheduleMetaCards();
      if (needed && instagramQueue.length) await sleep(1000);
    }
    instagramBusy = false;
  }

  // Publication times never change, so a work's page is read once and not again on the next visit.
  const instagramDatesLoaded = metaPlatform !== 'instagram' ? null : (async () => {
    try {
      const saved = (await chrome.storage.local.get(INSTAGRAM_DATES_KEY))[INSTAGRAM_DATES_KEY] || {};
      for (const [id, unix] of Object.entries(saved)) {
        const date = FBIGParser.formatDateResult(unix, '作品发布时间 (ID匹配)');
        if (date && !idCache.has(id)) idCache.set(id, date);
      }
      scheduleMetaCards();
    } catch { /* The times are read again from the pages. */ }
  })();
  async function rememberInstagramDate(id) {
    try {
      const saved = (await chrome.storage.local.get(INSTAGRAM_DATES_KEY))[INSTAGRAM_DATES_KEY] || {};
      const entries = Object.entries({ ...saved, [id]: idCache.get(id).unix }).slice(-1000);
      await chrome.storage.local.set({ [INSTAGRAM_DATES_KEY]: Object.fromEntries(entries) });
    } catch { /* Only costs one more read next time. */ }
  }

  function loadProfilePages() {
    const profile = FBIGParser.profileKey(location.href)?.split('/')[1];
    if (!profile) return;
    if (/\/reels\/?$/.test(location.pathname)) requestInstagramPage(`/${profile}/`, true);
    else requestInstagramPage(`/${profile}/reels/`, true);
  }

  // Until the real time has been read, show the day estimated from the ID, marked with "~".
  // Estimates stay on the card; the collection and the time card use published times only.
  function cardDate(id) {
    const exact = idCache.get(id);
    if (exact) return { ...exact, label: exact.dateTimeStr.slice(0, 16) };
    if (metaPlatform !== 'instagram') return null;
    const estimate = FBIGParser.formatDateResult(FBIGParser.extractInstagramIdUnix(id), '');
    return estimate && { ...estimate, label: '~' + estimate.dateStr, dateTimeStr: '~' + estimate.dateTimeStr };
  }

  // Average plays per hour since publishing, e.g. "3.4K/h". Only from a real time and an exact count.
  function hourlyPlays(id, unix) {
    const count = metaPlayCounts.get(metaPlayAliases.get(id) || id)?.count ?? workStatsById.get(id)?.plays;
    const hours = (Date.now() / 1000 - unix) / 3600;
    if (typeof count !== 'number' || hours < 1 || count / hours < 1) return '';
    return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(count / hours) + '/h';
  }

  function formatMetaPlayCount(id) {
    const count = metaPlayCounts.get(metaPlayAliases.get(id) || id)?.count;
    if (count == null) return '';
    const value = typeof count === 'number' ? metaPlayNumber.format(count) : count;
    return chrome.i18n?.getMessage('metaPlayCount', [String(value)]) || `播放量 ${value}`;
  }

  const supportsMetaPlayCounts = metaPlatform === 'facebook' || metaPlatform === 'instagram';
  const metaCardLinks = metaPlatform === 'instagram'
    ? 'a[href*="/reel/"], a[href*="/reels/"], a[href*="/p/"], a[href*="/tv/"]'
    : 'a[href*="/reel/"], a[href*="/reels/"], a[href*="/videos/"], a[href*="/posts/"], a[href*="watch?"], a[href*="v="]';
  let metaCardFrame = null;
  let metaCardStyle;

  const CARD_CSS = `
    [data-traceflow-meta-anchor] { position: relative; }
    .traceflow-work-meta {
      display: inline-flex; flex-direction: column; gap: 2px; pointer-events: none; max-width: calc(100% - 12px); box-sizing: border-box;
      background: rgba(18, 22, 29, .9); color: white; border-radius: 4px;
      padding: 3px 6px; font: 600 12px/1.4 system-ui, sans-serif;
    }
    .traceflow-work-meta > * {
      display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    /* In a feed post: one quiet line in the page's own colours, not a box over the picture. */
    .traceflow-work-meta.is-post {
      display: flex; flex-flow: row wrap; align-items: center; gap: 4px 14px; max-width: 100%;
      padding: 8px 4px; border-radius: 0; background: none; color: inherit; font-size: 13px; font-weight: 500;
    }
    .is-post > * { display: inline-flex; align-items: center; gap: 5px; font-variant-numeric: tabular-nums; }
    .is-post svg { flex: none; opacity: .7; }
    .is-post > .traceflow-rate { padding: 1px 9px; border-radius: 999px; font-weight: 700; color: #d9480f; background: rgba(247, 103, 7, .16); }
    a > .traceflow-work-meta {
      position: absolute; top: 6px; left: 6px; z-index: 2;
      inline-size: max-content; max-inline-size: var(--traceflow-meta-width, calc(100% - 12px));
    }
    .is-tile { position: absolute; top: 6px; left: 6px; z-index: 2; flex-flow: row wrap; align-items: center; gap: 2px 6px; max-width: calc(100% - 12px); inline-size: max-content; font-variant-numeric: tabular-nums; }
    .is-tile > .traceflow-rate { color: #ffb380; }
    .is-post:not(:first-child) { padding: 2px 0 6px; }
    .is-post.on-dark > .traceflow-rate { color: #ff9a4d; }
    .is-post > .post-author { display: block; flex: 1 0 100%; min-width: 0; font-weight: 400; pointer-events: auto; }
    .post-author .author-line { display: flex; flex-flow: row wrap; align-items: center; gap: 3px 12px; }
    .author-line > span, .author-line > a { display: inline-flex; align-items: center; gap: 4px; min-width: 0; max-width: 220px; opacity: .75; color: inherit; text-decoration: none; }
    .author-line > .strong { opacity: 1; font-weight: 700; }
    .author-line > * > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .author-line > a { opacity: 1; color: #1d9bf0; }
    .author-line > a:hover { text-decoration: underline; }
    .post-author button { display: inline-flex; align-items: center; gap: 3px; height: 24px; margin: 0; padding: 0 10px; border: 1px solid rgba(128, 140, 150, .4); border-radius: 999px; font: inherit; font-size: 12px; color: inherit; background: rgba(128, 140, 150, .14); cursor: pointer; }
    .post-author button:hover { background: rgba(128, 140, 150, .28); }
    .post-author button:focus-visible { outline: 2px solid #1d9bf0; outline-offset: 1px; }
    .author-card { margin-top: 8px; padding: 12px 14px; border: 1px solid rgba(128, 140, 150, .35); border-radius: 14px; background: rgba(128, 140, 150, .08); cursor: default; }
    .author-card p { margin: 8px 0 0; font-size: 14px; line-height: 1.55; white-space: pre-line; overflow-wrap: anywhere; }
  `;

  // Labels on the works listed by the other sites. They print likes or views on their tiles already,
  // so tiles get what is missing there: the exact time and the hourly pace.
  const uiLocale = chrome.i18n?.getUILanguage?.() || 'zh-CN';
  const compactNumber = new Intl.NumberFormat(uiLocale, { notation: 'compact', maximumFractionDigits: 1 });
  const fullNumber = new Intl.NumberFormat(uiLocale);
  const message = (name, value, fallback) => chrome.i18n?.getMessage(name, value === undefined ? undefined : [String(value)]) || fallback;

  function authorFor(id, href) {
    const handle = /^\/@?([\w.]+)\//.exec(href ? new URL(href, location.href).pathname : '')?.[1]?.toLowerCase();
    return authors.get(authorOfWork.get(id)) || authors.get(handle) || authors.get(instagramVideoAuthors.get(id)) || null;
  }

  // "2.2万 粉丝 · 279 关注 · 2025 · place · link", in the feed and in the panel.
  function authorFacts(author, full = false) {
    const amount = (value) => typeof value === 'number' ? (full ? fullNumber : compactNumber).format(value) : value;
    const date = author.joined && new Date(author.joined * 1000);
    const when = date && (full ? new Intl.DateTimeFormat(uiLocale, { year: 'numeric', month: 'long' }).format(date) : String(date.getFullYear()));
    return [
      author.followers != null && { text: message('metaFollowers', amount(author.followers), `${amount(author.followers)} 粉丝`), strong: true },
      author.following != null && { text: message('metaFollowing', amount(author.following), `${amount(author.following)} 关注`) },
      when && { text: message('metaJoined', when, `${when} 加入`), icon: 'calendar' },
      author.place && { text: author.place, icon: 'place' },
      author.link && { text: new URL(author.link).hostname.replace(/^www\./, ''), icon: 'link', href: author.link }
    ].filter(Boolean);
  }
  function authorLine(author, full, size = 14) {
    const line = document.createElement('span');
    line.className = 'author-line';
    for (const fact of authorFacts(author, full)) {
      const node = document.createElement(fact.href ? 'a' : 'span');
      if (fact.href) {
        Object.assign(node, { href: fact.href, target: '_blank', rel: 'noopener noreferrer nofollow' });
        node.addEventListener('click', (event) => event.stopPropagation());
      }
      if (fact.strong) node.className = 'strong';
      const text = document.createElement('span');
      text.textContent = fact.text;
      if (fact.icon) node.append(drawPanelIcon(fact.icon, size));
      node.append(text);
      node.title = fact.text;
      line.append(node);
    }
    return line;
  }
  // Row under a feed post's date: short facts, with the exact numbers and the bio behind "more".
  function postAuthor(key, author, refresh) {
    const box = document.createElement('div');
    box.className = 'post-author';
    const open = openAuthors.has(key);
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? message('metaLess', undefined, '收起') : message('metaMore', undefined, '展开');
    toggle.append(drawPanelIcon(open ? 'expand' : 'fold', 12));
    toggle.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (open) openAuthors.delete(key); else openAuthors.add(key);
      refresh();
    });
    const line = authorLine(author, false);
    if (author.bio || author.joined) line.append(toggle);
    box.append(line);
    if (open) {
      const card = document.createElement('div');
      card.className = 'author-card';
      card.addEventListener('click', (event) => event.stopPropagation());
      card.append(authorLine(author, true));
      if (author.bio) {
        const bio = document.createElement('p');
        bio.textContent = author.bio;
        card.append(bio);
      }
      box.append(card);
    }
    return box;
  }

  const PLATFORM_CARDS = {
    tiktok: 'a[href*="/video/"], a[href*="/photo/"]',
    douyin: 'a[href*="/video/"], a[href*="/note/"]',
    kuaishou: 'a[href*="/short-video/"], a[href*="photoId="]',
    xiaohongshu: 'a[href*="/explore/"], a[href*="/discovery/item/"], a[href*="/user/profile/"]',
    x: 'article a[href*="/status/"]'
  }[metaPlatform];
  const platformBadges = new Map();
  let platformCardFrame = null;

  function schedulePlatformCards() {
    if (!PLATFORM_CARDS || platformCardFrame !== null) return;
    platformCardFrame = setTimeout(() => {
      platformCardFrame = null;
      if (!chrome.runtime?.id) return;
      const cards = new Map();
      const hrefs = new Map();
      for (const link of document.querySelectorAll(PLATFORM_CARDS)) {
        const id = FBIGParser.extractTargetId(link.href);
        if (!id || FBIGParser.detectPlatform(link.href) !== metaPlatform) continue;
        if (metaPlatform === 'x') {
          // The link around the time names the post; a quoted post inside it comes later.
          const article = link.closest('article');
          if (link.querySelector('time') && !cards.has(article)) {
            cards.set(article, id);
            hrefs.set(article, link.href);
          }
          continue;
        }
        const cover = link.querySelector('img, video, canvas, [style*="background-image"]');
        const box = cover?.getBoundingClientRect();
        if (!box || box.width < 100 || box.height < 100) continue;
        const card = getComputedStyle(link).display === 'inline' && cover.parentElement !== link ? cover.parentElement : link;
        if (![...cards].some(([other, known]) => known === id && other.parentElement === card.parentElement)) cards.set(card, id);
      }
      for (const [card, badge] of platformBadges) {
        if (card.isConnected && cards.get(card) && badge.dataset.work === cards.get(card)) continue;
        badge.remove();
        card.removeAttribute('data-traceflow-meta-anchor');
        platformBadges.delete(card);
      }
      for (const [card, id] of cards) {
        const inPost = metaPlatform === 'x';
        const unix = idCache.get(id)?.unix ?? (metaPlatform === 'x' ? FBIGParser.extractTwitterSnowflakeUnix(id) :
          metaPlatform === 'xiaohongshu' ? FBIGParser.extractXhsObjectIdUnix(id) :
            metaPlatform === 'kuaishou' ? null : FBIGParser.extractTikTokSnowflakeUnix(id));
        const date = unix && FBIGParser.formatDateResult(unix, '');
        if (!date) continue;
        const views = inPost ? workStatsById.get(id)?.plays : null;
        const rate = hourlyPlays(id, unix);
        const author = inPost && authorFor(id, hrefs.get(card));
        const authorKey = author && (author.handle || author.name);
        const shown = JSON.stringify([date.dateTimeStr, views, rate, author, openAuthors.has(authorKey)]);
        let badge = platformBadges.get(card);
        if (badge?.isConnected && badge.dataset.shown === shown) continue;
        if (!metaCardStyle) {
          metaCardStyle = document.createElement('style');
          metaCardStyle.textContent = CARD_CSS;
          document.head.append(metaCardStyle);
        }
        if (!badge) {
          badge = document.createElement('span');
          badge.className = `traceflow-work-meta ${inPost ? 'is-post' : 'is-tile'}`;
          platformBadges.set(card, badge);
        }
        const item = (className, text, iconName) => {
          const node = document.createElement('span');
          node.className = className;
          node.textContent = text;
          if (iconName) node.prepend(drawPanelIcon(iconName, 15));
          return node;
        };
        const when = date.dateTimeStr.slice(0, 16);
        const rows = [item('', inPost ? chrome.i18n?.getMessage('metaPublished', [when]) || `发布于 ${when}` : when, inPost && 'calendar')];
        if (views != null) {
          const value = typeof views === 'number' ? metaPlayNumber.format(views) : views;
          rows.push(item('', chrome.i18n?.getMessage('metaViews', [value]) || `浏览量 ${value}`, 'view'));
        }
        if (rate) rows.push(item('traceflow-rate', rate));
        badge.classList.toggle('on-dark', inPost && isDarkPage());
        if (author) rows.push(postAuthor(authorKey, author, schedulePlatformCards));
        badge.replaceChildren(...rows);
        badge.dataset.shown = shown;
        badge.dataset.work = id;
        if (!inPost && getComputedStyle(card).position === 'static') card.setAttribute('data-traceflow-meta-anchor', '');
        if (inPost) {
          // Under the author's name: the header row is the outermost block that still excludes the action bar.
          let header = card.querySelector('[data-testid="User-Name"]');
          while (header && header.parentElement !== card && !header.parentElement.querySelector('[role="group"]')) header = header.parentElement;
          if (header && header.parentElement !== card) {
            if (header.nextElementSibling !== badge) header.after(badge);
          } else if (badge.parentElement !== card) card.prepend(badge);
        } else if (badge.parentElement !== card) card.prepend(badge);
      }
    }, 250);
  }
  if (PLATFORM_CARDS) {
    const cardObserver = new MutationObserver((records) => {
      if (!chrome.runtime?.id) { cardObserver.disconnect(); return; }
      if (records.some((record) => ![...record.addedNodes].every((node) => node.classList?.contains('traceflow-work-meta')) || record.removedNodes.length)) schedulePlatformCards();
    });
    cardObserver.observe(document.documentElement, { childList: true, subtree: true });
    schedulePlatformCards();
  }

  function scheduleMetaCards() {
    if (metaCardFrame !== null) return;
    metaCardFrame = requestAnimationFrame(() => {
      metaCardFrame = null;
      if (!chrome.runtime?.id || (metaPlatform !== 'instagram' && !metaPlayCounts.size && !idCache.size)) return;
      const cards = new Map();
      const staticAnchors = new Set();
      const instagramCoverWidths = new Map();
      for (const link of document.querySelectorAll(metaCardLinks)) {
        if (FBIGParser.detectPlatform(link.href) !== metaPlatform) continue;
        const linkId = FBIGParser.extractTargetId(link.href);
        const id = metaPlayAliases.get(linkId) || linkId;
        if (!id) continue;
        if (metaPlatform === 'facebook' && /\/(?:reels?|videos)\/|\/watch|[?&]v=/.test(link.href)) facebookVideos.add(id);
        // Meta also renders Reel previews as CSS backgrounds, with no img/video element.
        const thumbnail = link.querySelector('img, video, [role="img"], [style*="background-image"]') ||
          (getComputedStyle(link).backgroundImage !== 'none' ? link :
            Array.from(link.children).find(child => !child.classList.contains('traceflow-work-meta') && getComputedStyle(child).backgroundImage !== 'none'));
        const article = link.closest('article, [role="article"]');
        const card = thumbnail ? link : article?.querySelector('video') ? article : null;
        if (card) {
          if (card.tagName === 'A') {
            const style = getComputedStyle(card);
            const linkWidth = metaPlatform === 'instagram' ? card.getBoundingClientRect().width : 0;
            if (metaPlatform === 'instagram' && (style.display === 'inline' || linkWidth <= 12)) {
              // An inline link can span the cover without providing a usable containing block.
              // Keep the site's positioning so its native counter retains the cover width.
              const coverWidth = Math.max(linkWidth, thumbnail.getBoundingClientRect().width);
              const width = coverWidth > 12 ? coverWidth : card.parentElement?.getBoundingClientRect().width;
              instagramCoverWidths.set(card, width > 12 ? `${width - 12}px` : 'calc(100svw - 12px)');
            } else if (style.position === 'static') {
              staticAnchors.add(card);
            }
          }
          // A feed container with several linked videos cannot identify which one is playing.
          cards.set(card, cards.has(card) && cards.get(card) !== id ? null : id);
        }
      }
      // Inside a feed post, label the post itself: a label on the preview covers the author's name,
      // and the same work must not be labelled twice. Posts linking several works keep separate labels.
      const posts = new Map();
      for (const [card, id] of cards) {
        const article = card.tagName === 'A' && card.closest('article, [role="article"]');
        if (!article || !id) continue;
        const previews = posts.get(article) || new Map();
        if (previews.has(id)) cards.delete(card); else previews.set(id, card);
        posts.set(article, previews);
      }
      for (const [article, previews] of posts) {
        const [[id, preview]] = previews;
        if (previews.size > 1 || cards.has(article) && cards.get(article) !== id) continue;
        cards.delete(preview);
        cards.set(article, id);
      }
      if (metaPlatform === 'instagram') {
        for (const [card, id] of cards) {
          if (!id) continue;
          const { top, bottom } = card.getBoundingClientRect();
          if (bottom < 0 || top > innerHeight) continue;
          const author = instagramVideoAuthors.get(id);
          if (author && !metaPlayCounts.has(id)) requestInstagramPage(`/${author}/reels/`, true);
          if (!idCache.has(id)) requestInstagramPage(`/p/${id}/`);
        }
      }
      for (const [card, badge] of metaCardBadges) {
        const id = cards.get(card);
        if (id && (formatMetaPlayCount(id) || cardDate(id))) continue;
        badge.remove();
        card.removeAttribute('data-traceflow-meta-anchor');
        metaCardBadges.delete(card);
      }
      for (const [card, id] of cards) {
        const label = formatMetaPlayCount(id);
        const published = id && cardDate(id);
        if (!id || (!label && !published)) continue;
        let badge = metaCardBadges.get(card);
        if (!badge) {
          if (!metaCardStyle) {
            metaCardStyle = document.createElement('style');
            metaCardStyle.textContent = CARD_CSS;
            document.head.append(metaCardStyle);
          }
          badge = document.createElement('span');
          badge.className = 'traceflow-work-meta';
          card.prepend(badge);
          metaCardBadges.set(card, badge);
        } else if (badge.parentElement !== card) {
          card.prepend(badge);
        }
        const coverWidth = instagramCoverWidths.get(card);
        if (coverWidth) {
          card.removeAttribute('data-traceflow-meta-anchor');
          badge.style.setProperty('--traceflow-meta-width', coverWidth);
        } else {
          if (staticAnchors.has(card)) card.setAttribute('data-traceflow-meta-anchor', '');
          badge.style.removeProperty('--traceflow-meta-width');
        }
        // Photos have no play count. Say it is unavailable only for a video, and on Instagram only
        // after the author's page has been read without finding it.
        const missing = !label && (metaPlatform === 'facebook' ? facebookVideos.has(id) : instagramVideoAuthors.has(id) &&
          (instagramBlocked || instagramPages.get(`/${instagramVideoAuthors.get(id)}/reels/`) === 'done'));
        const inPost = card.tagName !== 'A';
        badge.classList.toggle('is-post', inPost);
        const rate = inPost && idCache.has(id) ? hourlyPlays(id, published.unix) : '';
        const author = inPost && authorFor(id);
        const authorKey = author && (author.handle || author.name);
        const fingerprint = JSON.stringify([published?.dateTimeStr ?? null, label, missing, inPost, rate, author, openAuthors.has(authorKey)]);
        if (badge.dataset.metadata !== fingerprint) {
          const rows = [];
          if (published) {
            const time = document.createElement('time');
            time.dateTime = published.iso;
            time.title = published.dateTimeStr;
            time.textContent = chrome.i18n?.getMessage('metaPublished', [published.label]) || `发布于 ${published.label}`;
            rows.push(time);
          }
          const plays = document.createElement('span');
          plays.textContent = label || (missing ? chrome.i18n?.getMessage('metaViewsUnavailable') || '播放量未提供' : '');
          if (plays.textContent) rows.push(plays);
          if (inPost) {
            const draw = (row, name) => row?.prepend(drawPanelIcon(name, 15));
            draw(rows.find(row => row.tagName === 'TIME'), 'calendar');
            draw(rows.find(row => row === plays), 'play');
            if (rate) {
              const pace = document.createElement('span');
              pace.className = 'traceflow-rate';
              if (isDarkPage()) pace.style.color = '#ff9a4d';
              pace.textContent = rate;
              pace.title = rate;
              rows.push(pace);
            }
            if (author) rows.push(postAuthor(authorKey, author, scheduleMetaCards));
          }
          badge.replaceChildren(...rows);
          badge.dataset.metadata = fingerprint;
          badge.title = [published?.dateTimeStr, plays.textContent].filter(Boolean).join(' · ');
        }
      }
    });
  }

  if (supportsMetaPlayCounts) {
    if (metaPlatform === 'instagram') {
      window.addEventListener('resize', scheduleMetaCards, { passive: true });
      let settled;
      window.addEventListener('scroll', () => { clearTimeout(settled); settled = setTimeout(scheduleMetaCards, 300); }, { passive: true });
    }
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
      const resp = await fetch(url, { credentials: 'include', headers: { Accept: 'text/html' } });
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
      let txt = s.textContent;
      if (!txt) continue;
      if (/^\s*%(?:7B|5B)/i.test(txt)) {
        // Douyin percent-encodes its page data.
        try { txt = decodeURIComponent(txt); } catch { continue; }
      }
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
        // Instagram leaves the work data out unless an HTML page is asked for.
        const resp = await fetch(url, { credentials: 'include', headers: { Accept: 'text/html' } }).catch(() => null);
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
      return `下载 ${cached.imageUrls.length} 张`;
    }
    if ((result?.url || location.href).includes('/photo/')) {
      return '下载图文';
    }
    return '下载原片';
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

  // The account signed in on this page, read from what the page itself holds. Shown in the panel only:
  // never stored, sent or attached to collected works.
  let pageAccount = null;
  let accountTries = 0;
  function readAccount(platform) {
    if (pageAccount || accountTries >= 12) return pageAccount;
    accountTries++;
    const account = (name, avatar) => typeof name === 'string' && name.trim()
      ? { name: name.trim().slice(0, 60), avatar: /^https:\/\//.test(avatar || '') ? avatar : '' } : null;
    const search = (selector, marker, match) => {
      for (const script of document.querySelectorAll(selector)) {
        const text = script.textContent;
        if (!text.includes(marker)) continue;
        for (const root of FBIGParser.parseJsonBlocksFromText(script.id ? script.outerHTML : /^\s*[[{]/.test(text) ? text : `<script>${text}</script>`)) {
          const stack = [root];
          while (stack.length) {
            const node = stack.pop();
            if (!node || typeof node !== 'object') continue;
            const found = match(node);
            if (found) return found;
            for (const value of Object.values(node)) if (value && typeof value === 'object') stack.push(value);
          }
        }
      }
      return null;
    };
    const readers = {
      x() {
        const button = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
        const name = button && [...button.querySelectorAll('span')].map(span => span.textContent.trim()).find(text => text && !text.startsWith('@'));
        return account(name, button?.querySelector('img')?.src);
      },
      instagram: () => search('script[type="application/json"]', 'PolarisViewer', node => Array.isArray(node) && node[0] === 'PolarisViewer' && node[2]?.data?.username
        ? account(node[2].data.username, node[2].data.profile_pic_url) : null),
      facebook: () => search('script[type="application/json"]', 'CurrentUserInitialData', node => Array.isArray(node) && node[0] === 'CurrentUserInitialData' && Number(node[2]?.USER_ID) > 0
        ? account(node[2].NAME, document.querySelector('[role="banner"] svg image, [role="navigation"] svg image')?.getAttribute('xlink:href')) : null),
      tiktok: () => search('#__UNIVERSAL_DATA_FOR_REHYDRATION__', 'uniqueId', node => {
        const user = node['webapp.app-context']?.user;
        return user?.uniqueId ? account(user.nickName || user.uniqueId, [user.avatarUri].flat()[0]) : null;
      }),
      douyin: () => search('#RENDER_DATA', 'nickname', node => {
        const user = node.user?.isLogin && (node.user.info || node.user);
        return user ? account(user.nickname, user.avatarUrl || user.avatarThumb) : null;
      }),
      xiaohongshu: () => search('script:not([src])', '__INITIAL_STATE__', node => {
        const user = node.user?.userInfo?._rawValue || node.user?.userInfo;
        return user?.nickname && !user.guest ? account(user.nickname, user.images || user.imageb) : null;
      })
    };
    try { pageAccount = readers[platform]?.() || null; } catch { /* The header falls back to the product name. */ }
    return pageAccount;
  }

  // The panel can be moved out of the way by its header; the place is kept for every site.
  const PANEL_PLACE_KEY = 'page_panel_place';
  let panelPlace = null;
  let panelDragging = false;
  function placePanel() {
    const host = document.getElementById(BADGE_ID);
    if (!host) return;
    const { width, height } = host.getBoundingClientRect();
    const keep = (value, size, room) => Math.max(8, Math.min(value, Math.max(8, room - size - 8)));
    host.style.right = `${keep(panelPlace?.right ?? 20, width, innerWidth)}px`;
    host.style.bottom = `${keep(panelPlace?.bottom ?? 20, height, innerHeight)}px`;
  }
  function dragPanel(handle) {
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target.closest('button')) return;
      const host = document.getElementById(BADGE_ID);
      const box = host.getBoundingClientRect();
      const from = { x: event.clientX, y: event.clientY, right: innerWidth - box.right, bottom: innerHeight - box.bottom };
      handle.setPointerCapture(event.pointerId);
      const move = (e) => {
        if (!panelDragging && Math.hypot(e.clientX - from.x, e.clientY - from.y) < 4) return;
        panelDragging = true;
        panelPlace = { right: from.right - (e.clientX - from.x), bottom: from.bottom - (e.clientY - from.y) };
        placePanel();
      };
      const end = () => {
        handle.removeEventListener('pointermove', move);
        if (!panelDragging) return;
        panelDragging = false;
        panelPlace = { right: parseFloat(host.style.right), bottom: parseFloat(host.style.bottom) };
        chrome.storage?.local?.set({ [PANEL_PLACE_KEY]: panelPlace }).catch(() => {});
        if (lastResult) renderBadge(lastResult);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', end, { once: true });
      handle.addEventListener('pointercancel', end, { once: true });
    });
    handle.addEventListener('dblclick', (event) => {
      if (event.target.closest('button')) return;
      panelPlace = null;
      chrome.storage?.local?.remove(PANEL_PLACE_KEY).catch(() => {});
      placePanel();
    });
  }
  window.addEventListener('resize', placePanel, { passive: true });

  let panelTab = 'work';
  let panelSettings = false;
  let panelLists = { collected: [], downloads: [] };
  async function loadPanelLists() {
    try {
      const data = await chrome.storage.local.get([COLLECTED_KEY, 'traceflow_downloads']);
      panelLists = {
        collected: (data[COLLECTED_KEY] || []).slice(0, 5),
        downloads: Object.values(data.traceflow_downloads || {}).sort((a, b) => b.at - a.at).slice(0, 5)
      };
    } catch { /* The lists stay as they were. */ }
  }

  const PANEL_COLLAPSED_KEY = 'page_panel_collapsed';
  let panelCollapsed = false;
  chrome.storage?.local?.get([PANEL_COLLAPSED_KEY, PANEL_PLACE_KEY]).then((data) => {
    panelCollapsed = data?.[PANEL_COLLAPSED_KEY] === true;
    const place = data?.[PANEL_PLACE_KEY];
    if (Number.isFinite(place?.right) && Number.isFinite(place?.bottom)) panelPlace = place;
    placePanel();
    if (panelCollapsed && document.getElementById(BADGE_ID)) renderBadge(lastResult);
  }).catch(() => {});

  // Match the page rather than the system: many of these sites have their own dark theme.
  function isDarkPage() {
    for (const element of [document.body, document.documentElement]) {
      const parts = element && getComputedStyle(element).backgroundColor.match(/[\d.]+/g)?.map(Number);
      if (!parts || parts.length < 3 || parts[3] === 0) continue;
      return parts[0] * 0.299 + parts[1] * 0.587 + parts[2] * 0.114 < 128;
    }
    return getComputedStyle(document.documentElement).colorScheme.includes('dark') && matchMedia('(prefers-color-scheme: dark)').matches;
  }

  // Hugeicons Free (MIT), the same set as extension/lib/kit.js.
  const PANEL_ICONS = {
    place: ["M13.6177 21.367C13.1841 21.773 12.6044 22 12.0011 22C11.3978 22 10.8182 21.773 10.3845 21.367C6.41302 17.626 1.09076 13.4469 3.68627 7.37966C5.08963 4.09916 8.45834 2 12.0011 2C15.5439 2 18.9126 4.09916 20.316 7.37966C22.9082 13.4393 17.599 17.6389 13.6177 21.367Z", "M15.5 11C15.5 12.933 13.933 14.5 12 14.5C10.067 14.5 8.5 12.933 8.5 11C8.5 9.067 10.067 7.5 12 7.5C13.933 7.5 15.5 9.067 15.5 11Z"],
    fold: ["M18 9.00005C18 9.00005 13.5811 15 12 15C10.4188 15 6 9 6 9"],
    settings: ["M15.5 12C15.5 13.933 13.933 15.5 12 15.5C10.067 15.5 8.5 13.933 8.5 12C8.5 10.067 10.067 8.5 12 8.5C13.933 8.5 15.5 10.067 15.5 12Z", "M21.011 14.0965C21.5329 13.9558 21.7939 13.8854 21.8969 13.7508C22 13.6163 22 13.3998 22 12.9669V11.0332C22 10.6003 22 10.3838 21.8969 10.2493C21.7938 10.1147 21.5329 10.0443 21.011 9.90358C19.0606 9.37759 17.8399 7.33851 18.3433 5.40087C18.4817 4.86799 18.5509 4.60156 18.4848 4.44529C18.4187 4.28902 18.2291 4.18134 17.8497 3.96596L16.125 2.98673C15.7528 2.77539 15.5667 2.66972 15.3997 2.69222C15.2326 2.71472 15.0442 2.90273 14.6672 3.27873C13.208 4.73448 10.7936 4.73442 9.33434 3.27864C8.95743 2.90263 8.76898 2.71463 8.60193 2.69212C8.43489 2.66962 8.24877 2.77529 7.87653 2.98663L6.15184 3.96587C5.77253 4.18123 5.58287 4.28891 5.51678 4.44515C5.45068 4.6014 5.51987 4.86787 5.65825 5.4008C6.16137 7.3385 4.93972 9.37763 2.98902 9.9036C2.46712 10.0443 2.20617 10.1147 2.10308 10.2492C2 10.3838 2 10.6003 2 11.0332V12.9669C2 13.3998 2 13.6163 2.10308 13.7508C2.20615 13.8854 2.46711 13.9558 2.98902 14.0965C4.9394 14.6225 6.16008 16.6616 5.65672 18.5992C5.51829 19.1321 5.44907 19.3985 5.51516 19.5548C5.58126 19.7111 5.77092 19.8188 6.15025 20.0341L7.87495 21.0134C8.24721 21.2247 8.43334 21.3304 8.6004 21.3079C8.76746 21.2854 8.95588 21.0973 9.33271 20.7213C10.7927 19.2644 13.2088 19.2643 14.6689 20.7212C15.0457 21.0973 15.2341 21.2853 15.4012 21.3078C15.5682 21.3303 15.7544 21.2246 16.1266 21.0133L17.8513 20.034C18.2307 19.8187 18.4204 19.711 18.4864 19.5547C18.5525 19.3984 18.4833 19.132 18.3448 18.5991C17.8412 16.6616 19.0609 14.6226 21.011 14.0965Z"],
    ai: ["M9 1.99994C10.6569 1.99994 12 3.34308 12 4.99994V18.9999C12 20.6568 10.6569 21.9999 9 21.9999C7.513 21.9999 6.27868 20.9181 6.04124 19.4985C5.99765 19.2379 5.76422 18.9999 5.5 18.9999C3.567 18.9999 2 17.4329 2 15.4999C2 14.4932 2.42496 13.5853 3.10536 12.9465C3.55702 12.5225 3.69627 11.6846 3.40597 11.1373C3.14681 10.6488 3 10.0915 3 9.49994C3 8.03508 3.89998 6.78115 5.17714 6.25964C5.6621 6.06162 6 5.52377 6 4.99994C6 3.34308 7.34315 1.99994 9 1.99994Z", "M15 1.99994C13.3431 1.99994 12 3.34308 12 4.99994V18.9999C12 20.6568 13.3431 21.9999 15 21.9999C16.487 21.9999 17.7213 20.9181 17.9588 19.4985C18.0024 19.2379 18.2358 18.9999 18.5 18.9999C20.433 18.9999 22 17.4329 22 15.4999C22 14.4932 21.575 13.5853 20.8946 12.9465C20.443 12.5225 20.3037 11.6846 20.594 11.1373C20.8532 10.6488 21 10.0915 21 9.49994C21 8.03508 20.1 6.78115 18.8229 6.25964C18.3379 6.06162 18 5.52377 18 4.99994C18 3.34308 16.6569 1.99994 15 1.99994Z", "M12 9.99994C12 11.1045 11.1046 11.9999 10 11.9999C8.89543 11.9999 8 11.1045 8 9.99994", "M16 14.9999C16 13.8954 15.1046 12.9999 14 12.9999C12.8954 12.9999 12 13.8954 12 14.9999"],
    chart: ["M21 21H10C6.70017 21 5.05025 21 4.02513 19.9749C3 18.9497 3 17.2998 3 14V3", "M13 10L13 21", "M18 13L18 21", "M8 13L8 20", "M21 7.98693C19.16 7.98693 17.1922 8.24252 15.8771 6.49346C14.3798 4.50218 11.6202 4.50218 10.1229 6.49346C8.80782 8.24252 6.84003 7.98693 5 7.98693H3"],
    next: ["M9.00005 6C9.00005 6 15 10.4189 15 12C15 13.5812 9 18 9 18"],
    view: ["M21.544 11.045C21.848 11.4713 22 11.6845 22 12C22 12.3155 21.848 12.5287 21.544 12.955C20.1779 14.8706 16.6892 19 12 19C7.31078 19 3.8221 14.8706 2.45604 12.955C2.15201 12.5287 2 12.3155 2 12C2 11.6845 2.15201 11.4713 2.45604 11.045C3.8221 9.12944 7.31078 5 12 5C16.6892 5 20.1779 9.12944 21.544 11.045Z", "M15 12C15 10.3431 13.6569 9 12 9C10.3431 9 9 10.3431 9 12C9 13.6569 10.3431 15 12 15C13.6569 15 15 13.6569 15 12Z"],
    calendar: ["M16 2V6M8 2V6", "M13 4H11C7.22876 4 5.34315 4 4.17157 5.17157C3 6.34315 3 8.22876 3 12V14C3 17.7712 3 19.6569 4.17157 20.8284C5.34315 22 7.22876 22 11 22H13C16.7712 22 18.6569 22 19.8284 20.8284C21 19.6569 21 17.7712 21 14V12C21 8.22876 21 6.34315 19.8284 5.17157C18.6569 4 16.7712 4 13 4Z", "M3 10H21", "M12.1258 14H12.0008M12.1258 18H12.0008M7.625 14H7.5M7.625 18H7.5M16.625 14H16.5M12.2508 14C12.2508 14.1381 12.1389 14.25 12.0008 14.25C11.8628 14.25 11.7508 14.1381 11.7508 14C11.7508 13.8619 11.8628 13.75 12.0008 13.75C12.1389 13.75 12.2508 13.8619 12.2508 14ZM12.2508 18C12.2508 18.1381 12.1389 18.25 12.0008 18.25C11.8628 18.25 11.7508 18.1381 11.7508 18C11.7508 17.8619 11.8628 17.75 12.0008 17.75C12.1389 17.75 12.2508 17.8619 12.2508 18ZM7.75 14C7.75 14.1381 7.63807 14.25 7.5 14.25C7.36193 14.25 7.25 14.1381 7.25 14C7.25 13.8619 7.36193 13.75 7.5 13.75C7.63807 13.75 7.75 13.8619 7.75 14ZM7.75 18C7.75 18.1381 7.63807 18.25 7.5 18.25C7.36193 18.25 7.25 18.1381 7.25 18C7.25 17.8619 7.36193 17.75 7.5 17.75C7.63807 17.75 7.75 17.8619 7.75 18ZM16.75 14C16.75 14.1381 16.6381 14.25 16.5 14.25C16.3619 14.25 16.25 14.1381 16.25 14C16.25 13.8619 16.3619 13.75 16.5 13.75C16.6381 13.75 16.75 13.8619 16.75 14Z"],
    play: ["M18.8906 12.846C18.5371 14.189 16.8667 15.138 13.5257 17.0361C10.296 18.8709 8.6812 19.7884 7.37983 19.4196C6.8418 19.2671 6.35159 18.9776 5.95624 18.5787C5 17.6139 5 15.7426 5 12C5 8.2574 5 6.3861 5.95624 5.42132C6.35159 5.02245 6.8418 4.73288 7.37983 4.58042C8.6812 4.21165 10.296 5.12907 13.5257 6.96393C16.8667 8.86197 18.5371 9.811 18.8906 11.154C19.0365 11.7084 19.0365 12.2916 18.8906 12.846Z"],
    copy: ["M7.5 14.5C7.5 11.2002 7.5 9.55025 8.52513 8.52513C9.55025 7.5 11.2002 7.5 14.5 7.5C17.7998 7.5 19.4497 7.5 20.4749 8.52513C21.5 9.55025 21.5 11.2002 21.5 14.5C21.5 17.7998 21.5 19.4497 20.4749 20.4749C19.4497 21.5 17.7998 21.5 14.5 21.5C11.2002 21.5 9.55025 21.5 8.52513 20.4749C7.5 19.4497 7.5 17.7998 7.5 14.5Z", "M7.5 16.5C6.10355 16.5 5.40533 16.5 4.84402 16.3036C3.83866 15.9518 3.0482 15.1613 2.69641 14.156C2.5 13.5947 2.5 12.8964 2.5 11.5V9.5C2.5 6.20017 2.5 4.55025 3.52513 3.52513C4.55025 2.5 6.20017 2.5 9.5 2.5H11.5C12.8964 2.5 13.5947 2.5 14.156 2.69641C15.1613 3.0482 15.9518 3.83866 16.3036 4.84402C16.5 5.40533 16.5 6.10355 16.5 7.5"],
    link: ["M10 13.229C10.1416 13.4609 10.3097 13.6804 10.5042 13.8828C11.7117 15.1395 13.5522 15.336 14.9576 14.4722C15.218 14.3121 15.4634 14.1157 15.6872 13.8828L18.9266 10.5114C20.3578 9.02184 20.3578 6.60676 18.9266 5.11718C17.4953 3.6276 15.1748 3.62761 13.7435 5.11718L13.03 5.85978", "M10.9703 18.14L10.2565 18.8828C8.82526 20.3724 6.50471 20.3724 5.07345 18.8828C3.64218 17.3932 3.64218 14.9782 5.07345 13.4886L8.31287 10.1172C9.74413 8.62761 12.0647 8.6276 13.4959 10.1172C13.6904 10.3195 13.8584 10.539 14 10.7708"],
    tick: ["M5 14L8.5 17.5L19 6.5"],
    alert: ["M12 8V12", "M12.125 15.75H12M12.25 15.75C12.25 15.8881 12.1381 16 12 16C11.8619 16 11.75 15.8881 11.75 15.75C11.75 15.6119 11.8619 15.5 12 15.5C12.1381 15.5 12.25 15.6119 12.25 15.75Z", "M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12Z"],
    close: ["M18.9991 19L5 5.00098", "M19 5L5.00092 18.999"],
    minimize: ["M19.002 12L5.00001 12"],
    expand: ["M17.9998 15C17.9998 15 13.5809 9.00001 11.9998 9C10.4187 8.99999 5.99985 15 5.99985 15"],
    download: ["M16.9504 12.1817C17.1981 12.814 16.5076 13.5726 15.1267 15.0899C13.6702 16.6902 12.9201 17.4904 12 17.5C11.0799 17.4904 10.3298 16.6902 8.87331 15.0899C7.49239 13.5726 6.80193 12.814 7.04964 12.1817C7.05868 12.1586 7.06851 12.1359 7.0791 12.1135C7.34928 11.542 8.24477 11.5029 10 11.5002V4.99998C10 4.53501 10 4.30253 10.0511 4.11179C10.1898 3.59414 10.5941 3.1898 11.1118 3.05111C11.3025 3 11.535 3 12 3C12.4649 3 12.6974 3 12.8882 3.05111C13.4058 3.1898 13.8102 3.59414 13.9489 4.11179C14 4.30253 14 4.53501 14 4.99998V11.5002C15.7552 11.5029 16.6507 11.542 16.9209 12.1135C16.9315 12.1359 16.9413 12.1586 16.9504 12.1817Z", "M5.00006 21H19.0001"],
    collect: ["M17.5 5.73041V6.00085M17.5 6.00085V6.29128M17.5 6.00085H17.7801M17.5 6.00085H17.25M18 6.00085C18 6.277 17.7761 6.50085 17.5 6.50085C17.2239 6.50085 17 6.277 17 6.00085C17 5.72471 17.2239 5.50085 17.5 5.50085C17.7761 5.50085 18 5.72471 18 6.00085Z", "M15.5 17.9995C12.6716 17.9995 11.2574 17.9995 10.3787 17.1208C9.5 16.2421 9.5 14.8279 9.5 11.9995V7.99945C9.5 5.17102 9.5 3.75681 10.3787 2.87813C11.2574 1.99945 12.6716 1.99945 15.5 1.99945C18.3284 1.99945 19.7426 1.99945 20.6213 2.87813C21.5 3.75681 21.5 5.17102 21.5 7.99945V11.9995C21.5 14.8279 21.5 16.2421 20.6213 17.1208C19.7426 17.9995 18.3284 17.9995 15.5 17.9995Z", "M6.62279 5.99878C4.49094 6.58122 3.36407 6.978 2.81621 7.92692C2.19489 9.00308 2.56092 10.3691 3.29297 13.1012L4.32825 16.9649C5.0603 19.6969 5.42632 21.0629 6.50248 21.6843C7.57864 22.3056 8.94466 21.9396 11.6767 21.2075L11.6769 21.2075C12.1594 21.0782 12.5993 20.9603 13 20.8479", "M9.5 13.9995L12.8693 10.6301C13.2731 10.2263 13.8208 9.99945 14.3919 9.99945C15.0873 9.99945 15.7399 10.3353 16.1441 10.9011L20.5 16.9995"]
  };
  function drawPanelIcon(name, size) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
      'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, value);
    for (const d of PANEL_ICONS[name]) svg.appendChild(document.createElementNS(ns, 'path')).setAttribute('d', d);
    return svg;
  }
  // Main colour with its text colour, then a readable accent for dark and for light pages (all at least 4.5:1).
  const PLATFORM_COLORS = {
    instagram: ['#d6246e', '#ffffff', '#ff7db0', '#b3185a'],
    facebook: ['#0866ff', '#ffffff', '#7db0ff', '#0757d9'],
    tiktok: ['#e0234a', '#ffffff', '#ff7d95', '#c4173c'],
    douyin: ['#25e0da', '#04211f', '#4fe9e4', '#0b6f6b'],
    kuaishou: ['#ff6a2b', '#230b00', '#ff9a6b', '#b83c08'],
    xiaohongshu: ['#e0203b', '#ffffff', '#ff8190', '#c2142d'],
    x: ['#1d9bf0', '#04121d', '#6cbcf5', '#0b6bb3']
  };
  const PANEL_CSS = `
    :host { all: initial; }
    *, ::before, ::after { box-sizing: border-box; }
    .panel {
      --bg: #ffffff; --card: #f7f9f9; --well: #ffffff; --track: #eff3f4; --line: #dfe5e8; --ink: #0f1419; --dim: #536471;
      --hover: rgba(15, 20, 25, .07); --ok: #1f8f50; --bad: #c93226; --pace: #c2410c;
      width: 336px; max-width: calc(100vw - 24px); max-height: calc(100vh - 40px); overflow: hidden auto; scrollbar-width: none;
      border: 1px solid var(--line); border-radius: 20px; color: var(--ink); background: var(--bg);
      box-shadow: 0 16px 40px -12px rgba(0, 0, 0, .35);
      font: 14px/1.5 Geist, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", system-ui, sans-serif; -webkit-font-smoothing: antialiased;
    }
    .panel.dark {
      --bg: #16181c; --card: #1f2226; --well: #16181c; --track: #202327; --line: #2f3336; --ink: #e7e9ea; --dim: #8b98a5;
      --hover: rgba(231, 233, 234, .1); --ok: #3ccf82; --bad: #ff7a70; --pace: #ff9a4d; color-scheme: dark;
    }
    .appearing { animation: rise 220ms cubic-bezier(.23, 1, .32, 1); }
    @keyframes rise { from { opacity: 0; transform: translateY(8px); } }
    p, dl, dd, h3, ul { margin: 0; padding: 0; }
    svg { display: block; flex: none; }
    button { margin: 0; padding: 0; border: 0; font: inherit; color: inherit; background: none; white-space: nowrap; cursor: pointer;
      transition: background-color 120ms ease, color 120ms ease, transform 160ms cubic-bezier(.25, .46, .45, .94); }
    button:active:not(:disabled) { transform: scale(.97); }
    :focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    header { display: flex; align-items: center; gap: 8px; padding: 12px 8px 8px 16px; cursor: grab; user-select: none; touch-action: none; }
    header:active { cursor: grabbing; }
    header button { cursor: pointer; }
    .avatar { position: relative; display: grid; place-items: center; flex: none; width: 32px; height: 32px; overflow: hidden; border-radius: 50%; font-weight: 700; color: var(--on-fill); background: var(--fill); }
    .avatar img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    header b { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 15px; font-weight: 700; }
    .chip { flex: none; padding: 2px 10px; border-radius: 999px; font-size: 12.5px; font-weight: 600; color: var(--accent); background: color-mix(in srgb, var(--fill) 16%, transparent); }
    header .chip { margin-right: auto; }
    .icon-btn { display: grid; place-items: center; flex: none; width: 34px; height: 34px; border-radius: 50%; color: var(--dim); }
    .icon-btn + .icon-btn { margin-left: -6px; }
    .icon-btn:hover, .icon-btn[aria-expanded="true"] { color: var(--ink); background: var(--hover); }
    .settings { margin: 0 14px 8px; padding: 4px 14px; border-radius: 12px; background: var(--card); }
    .toggle { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 9px 0; cursor: pointer; }
    .toggle input { appearance: none; position: relative; flex: none; width: 36px; height: 21px; margin: 0; border-radius: 999px; background: var(--dim); cursor: pointer; transition: background-color 150ms ease; }
    .toggle input::after { content: ""; position: absolute; top: 2.5px; left: 2.5px; width: 16px; height: 16px; border-radius: 50%; background: #fff; transition: transform 150ms ease; }
    .toggle input:checked { background: var(--fill); }
    .toggle input:checked::after { transform: translateX(15px); }
    .text-btn { display: block; width: 100%; padding: 9px 0; border-top: 1px solid var(--line); text-align: left; color: var(--dim); }
    .text-btn:hover { color: var(--ink); }
    .quick-row { display: flex; padding: 0 8px 8px; }
    .quick { position: relative; display: flex; flex: 1; align-items: center; justify-content: center; gap: 6px; height: 34px; border-radius: 10px; font-size: 13.5px; color: var(--dim); }
    .quick + .quick::before { content: ""; position: absolute; left: 0; width: 1px; height: 14px; background: var(--line); }
    .quick:hover { color: var(--ink); background: var(--hover); }
    .quick[data-state="done"] { color: var(--ok); }
    .quick[data-state="failed"] { color: var(--bad); }
    .tabs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 3px; margin: 0 14px; padding: 3px; border-radius: 13px; background: var(--track); }
    .tab { display: flex; align-items: center; justify-content: center; gap: 6px; height: 34px; border-radius: 10px; font-size: 14px; font-weight: 600; color: var(--dim); }
    .tab:hover { color: var(--ink); }
    .tab[aria-selected="true"] { color: var(--on-fill); background: var(--fill); }
    .card { padding: 14px 16px 16px; }
    .about { display: flex; gap: 12px; }
    .cover { flex: none; width: 60px; height: 80px; border-radius: 10px; object-fit: cover; background: var(--track); }
    .facts { min-width: 0; flex: 1; align-self: center; }
    .title { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 2; margin-bottom: 4px; font-size: 13.5px; line-height: 1.45; overflow-wrap: anywhere; color: var(--ink); }
    .timecode { display: block; font-size: 18px; font-weight: 700; line-height: 1.35; letter-spacing: -.01em; font-variant-numeric: tabular-nums; white-space: nowrap; }
    h3 { font-size: 15px; font-weight: 700; }
    .since, .card > p { font-size: 13px; color: var(--dim); }
    .since { display: flex; align-items: center; gap: 8px; }
    .pace { padding: 0 8px; border-radius: 999px; font-size: 12px; font-weight: 700; line-height: 20px; color: var(--pace); background: color-mix(in srgb, var(--pace) 16%, transparent); }
    .author { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--line); }
    .author-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .author-top b { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; }
    .more { display: flex; align-items: center; gap: 3px; flex: none; height: 24px; padding: 0 9px; border-radius: 999px; font-size: 12px; color: var(--dim); background: var(--track); }
    .more:hover { color: var(--ink); }
    .author-line { display: flex; flex-flow: row wrap; gap: 2px 12px; margin-top: 2px; font-size: 13px; color: var(--dim); }
    .author-line > * { display: inline-flex; align-items: center; gap: 4px; min-width: 0; max-width: 100%; color: inherit; text-decoration: none; }
    .author-line > * > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .author-line > .strong { font-weight: 600; color: var(--ink); }
    .author-line > a { color: var(--accent); }
    .bio { margin-top: 6px; max-height: 132px; overflow-y: auto; font-size: 13px; white-space: pre-line; overflow-wrap: anywhere; }
    .stats { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; margin-top: 14px; padding: 12px 0 2px; border-top: 1px solid var(--line); }
    .stats div { min-width: 0; padding-inline: 12px; }
    .stats div:first-child { padding-left: 0; }
    .stats div + div { border-left: 1px solid var(--line); }
    dt { font-size: 12.5px; color: var(--dim); }
    dd { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 17px; font-weight: 700; line-height: 1.35; font-variant-numeric: tabular-nums; }
    .stats small { font-size: 12px; color: var(--dim); font-variant-numeric: tabular-nums; }
    .deeds { display: flex; gap: 8px; margin-top: 14px; }
    .capture-btn, .outline-btn { display: flex; align-items: center; justify-content: center; gap: 3px; height: 40px; border-radius: 999px; font-size: 14px; font-weight: 700; }
    .capture-btn { flex: 1; min-width: 0; padding: 0 14px; overflow: hidden; text-overflow: ellipsis; color: var(--on-fill); font-variant-numeric: tabular-nums;
      background: linear-gradient(to right, var(--fill) var(--done, 100%), color-mix(in srgb, var(--fill) 62%, #000) var(--done, 100%)); }
    .capture-btn:hover:not(:disabled) { filter: brightness(1.08); }
    .capture-btn:disabled { cursor: default; }
    .outline-btn { padding: 0 12px 0 16px; border: 1px solid var(--line); font-weight: 600; }
    .outline-btn:hover { background: var(--hover); }
    .card > .outline-btn { width: 100%; margin-top: 12px; }
    .list { margin-top: 10px; list-style: none; }
    .list li { display: grid; padding: 8px 0; border-top: 1px solid var(--line); }
    .list a, .list span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; color: inherit; text-decoration: none; font-variant-numeric: tabular-nums; }
    .list a:hover { text-decoration: underline; text-underline-offset: 3px; }
    .list small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.5px; color: var(--dim); }
    .empty { padding: 14px 0 4px; }
    .collapsed { width: auto; border-radius: 999px; }
    .mini { display: flex; align-items: center; gap: 7px; height: 36px; padding: 0 15px 0 12px; font-size: 13.5px; font-weight: 600; font-variant-numeric: tabular-nums; }
    .mini:hover { background: var(--hover); }
    .mini svg { color: var(--accent); }
    @media (prefers-reduced-motion: reduce) { .appearing { animation: none; } button:active:not(:disabled) { transform: none; } }
  `;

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
    if (panelDragging) return;

    const dark = isDarkPage();
    const relative = result && `${FBIGParser.formatRelativeTime(new Date(result.unix * 1000))}发布`;
    // The page is scanned often; redraw only when something shown has changed, so that
    // feedback such as "copied" and the keyboard focus are not wiped out.
    const fingerprint = JSON.stringify([activeKey, playLabel, relative, result?.dateTimeStr, result?.source, collectedCount,
      autoCollectEnabled, panelCollapsed, dark, readAccount(FBIGParser.detectPlatform(location.href)), panelTab, panelSettings, panelLists, [...openAuthors], authorFor(String(result?.targetId || ''), result?.url), workStatsById.get(String(result?.targetId || FBIGParser.extractTargetId(result?.url || location.href))), result && getDownloadButtonLabel(result)]);
    let host = document.getElementById(BADGE_ID);
    if (host?.dataset.shown === fingerprint) return;
    let shadow = host?.shadowRoot;
    const appearing = !host;
    if (!host) {
      host = document.createElement('div');
      host.id = BADGE_ID;
      host.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483647;';
      shadow = host.attachShadow({ mode: 'open' });
      document.body.appendChild(host);
    }
    host.dataset.shown = fingerprint;
    const focused = shadow.activeElement?.dataset.action;
    shadow.replaceChildren();

    const make = (tag, className, text) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text) node.textContent = text;
      return node;
    };
    const drawIcon = drawPanelIcon;
    const button = (action, className, label, iconName, size = 16) => {
      const node = make('button', className);
      node.type = 'button';
      node.dataset.action = action;
      if (iconName) node.append(drawIcon(iconName, size));
      if (className === 'icon-btn') {
        node.title = label;
        node.setAttribute('aria-label', label);
      } else {
        node.append(make('span', '', label));
      }
      return node;
    };
    const copyAction = (action, label, iconName, value) => {
      const node = button(action, 'quick', label, iconName);
      const text = node.lastChild;
      node.addEventListener('click', async () => {
        const copied = await navigator.clipboard.writeText(value).then(() => true, () => false);
        node.dataset.state = copied ? 'done' : 'failed';
        node.firstChild.replaceWith(drawIcon(copied ? 'tick' : 'alert', 16));
        text.textContent = copied ? '已复制' : '复制失败';
        setTimeout(() => {
          delete node.dataset.state;
          node.firstChild.replaceWith(drawIcon(iconName, 16));
          text.textContent = label;
        }, 1400);
      });
      return node;
    };
    const setCollapsed = (value) => {
      panelCollapsed = value;
      chrome.storage?.local?.set({ [PANEL_COLLAPSED_KEY]: value }).catch(() => {});
      renderBadge(result);
      document.getElementById(BADGE_ID)?.shadowRoot.querySelector(value ? '[data-action="expand"]' : '[data-action="minimize"]')?.focus();
    };

    const style = document.createElement('style');
    style.textContent = PANEL_CSS;
    const root = make('section', `panel${dark ? ' dark' : ''}${appearing ? ' appearing' : ''}${panelCollapsed ? ' collapsed' : ''}`);
    root.setAttribute('aria-label', '溯光：当前作品');
    const [fill, onFill, accentDark, accentLight] = PLATFORM_COLORS[FBIGParser.detectPlatform(location.href)] || PLATFORM_COLORS.x;
    for (const [key, value] of Object.entries({ '--fill': fill, '--on-fill': onFill, '--accent': dark ? accentDark : accentLight })) root.style.setProperty(key, value);
    shadow.append(style, root);

    if (panelCollapsed) {
      const open = button('expand', 'mini', result?.dateTimeStr || playLabel, 'expand', 14);
      open.title = '展开溯光面板';
      open.addEventListener('click', () => setCollapsed(false));
      root.append(open);
      placePanel();
      return;
    }

    const platformId = FBIGParser.detectPlatform(location.href);
    const platform = { douyin: '抖音', kuaishou: '快手', xiaohongshu: '小红书', tiktok: 'TikTok', instagram: 'Instagram', facebook: 'Facebook', x: 'X' }[platformId];
    const redraw = () => renderBadge(result);
    const workId = String(result?.targetId || FBIGParser.extractTargetId(result?.url || location.href));

    // Account, platform, settings, minimise.
    const head = make('header');
    const me = readAccount(platformId);
    const avatar = make('span', 'avatar', [...new Intl.Segmenter().segment(me?.name || '溯')][0].segment.toUpperCase());
    if (me?.avatar) {
      const photo = make('img');
      photo.alt = '';
      photo.referrerPolicy = 'no-referrer';
      photo.addEventListener('error', () => photo.remove());
      photo.src = me.avatar;
      avatar.append(photo);
    }
    const name = make('b', '', me?.name || '溯光');
    name.title = me ? `当前网页登录的账号：${me.name}` : '溯光 TraceFlow';
    const settingsBtn = button('settings', 'icon-btn', '设置', 'settings', 18);
    settingsBtn.setAttribute('aria-expanded', String(panelSettings));
    settingsBtn.addEventListener('click', () => { panelSettings = !panelSettings; redraw(); });
    const minimizeBtn = button('minimize', 'icon-btn', '收起', 'minimize', 18);
    minimizeBtn.addEventListener('click', () => setCollapsed(true));
    head.append(avatar, name, make('span', 'chip', platform), settingsBtn, minimizeBtn);
    head.title = '按住拖动，双击回到右下角';
    dragPanel(head);
    root.append(head);

    if (panelSettings) {
      const box = make('div', 'settings');
      const toggle = make('label', 'toggle');
      const input = make('input');
      input.type = 'checkbox';
      input.dataset.action = 'collect';
      input.setAttribute('role', 'switch');
      input.checked = autoCollectEnabled;
      input.addEventListener('change', () => chrome.storage?.local?.set({ [AUTO_COLLECT_KEY]: input.checked }).catch(() => {}));
      toggle.append(make('span', '', '自动采集浏览过的作品'), input);
      const hide = button('close', 'text-btn', '这条作品不再显示面板');
      hide.addEventListener('click', () => {
        dismissedForUrl = activeKey;
        panelSettings = false;
        removeBadge();
      });
      box.append(toggle, hide);
      root.append(box);
    }

    // Quick actions.
    const quick = make('div', 'quick-row');
    const aiBtn = button('ai', 'quick', 'AI 助手', 'ai');
    aiBtn.addEventListener('click', async () => {
      const reply = await chrome.runtime.sendMessage({ t: 'open', target: { page: 'agent' } }).catch(() => null);
      if (reply?.ok) return;
      aiBtn.lastChild.textContent = '应用未打开';
      setTimeout(() => { aiBtn.lastChild.textContent = 'AI 助手'; }, 1800);
    });
    if (result) quick.append(copyAction('copy-time', '复制时间', 'copy', result.dateTimeStr));
    quick.append(copyAction('copy-link', '复制链接', 'link', FBIGParser.savedUrl(result?.url || location.href)), aiBtn);
    root.append(quick);

    // Three views, one filled tab.
    const tabs = make('div', 'tabs');
    tabs.setAttribute('role', 'tablist');
    const TABS = [['work', '数据', 'chart'], ['collected', collectedCount ? `采集 ${collectedCount > 999 ? '999+' : collectedCount}` : '采集', 'collect'], ['downloads', '下载', 'download']];
    TABS.forEach(([id, label, iconName], index) => {
      const tab = button(`tab-${id}`, 'tab', label, iconName, 15);
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(panelTab === id));
      tab.tabIndex = panelTab === id ? 0 : -1;
      const show = async (next) => {
        panelTab = next;
        if (next !== 'work') await loadPanelLists();
        redraw();
        document.getElementById(BADGE_ID)?.shadowRoot.querySelector(`[data-action="tab-${next}"]`)?.focus();
      };
      tab.addEventListener('click', () => show(id));
      tab.addEventListener('keydown', (event) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        event.stopPropagation();
        show(TABS[(index + step + TABS.length) % TABS.length][0]);
      });
      tabs.append(tab);
    });
    root.append(tabs);

    const openBtn = button('open', 'outline-btn', '打开工作台');
    openBtn.append(drawIcon('next', 15));
    openBtn.addEventListener('click', () => chrome.runtime.sendMessage({ t: 'tracecut-open' }).catch(() => {}));
    const card = make('div', 'card');
    root.append(card);
    const restoreFocus = () => { placePanel(); if (focused) shadow.querySelector(`[data-action="${focused}"]`)?.focus(); };

    if (panelTab !== 'work') {
      const collected = panelTab === 'collected';
      card.append(make('h3', '', collected ? '最近采集' : '最近下载'),
        make('p', '', collected ? (autoCollectEnabled ? '浏览作品时自动记下时间和链接。' : '自动采集已暂停，可以在右上角设置里打开。') : '完成的下载会自动登记到素材库。'));
      const list = make('ul', 'list');
      for (const item of panelLists[panelTab]) {
        const row = make('li');
        if (collected) {
          const link = make('a', '', item.dateTimeStr);
          if (/^https?:/.test(item.url)) Object.assign(link, { href: item.url, target: '_blank', rel: 'noopener noreferrer' });
          row.append(link, make('small', '', (item.title || item.url).replace(/^https?:\/\/(www\.)?/, '')));
        } else {
          const state = item.state === 'interrupted' ? '下载失败' : item.sync === 'imported' ? '已入素材库' : item.state === 'complete' ? '已保存' : item.state === 'erased' ? '浏览器记录已清除' : '下载中';
          row.append(make('span', '', item.title || item.path?.split(/[\\/]/).pop() || '未命名下载'), make('small', '', state));
        }
        list.append(row);
      }
      card.append(list.children.length ? list : make('p', 'empty', collected ? '还没有采集到作品。' : '还没有下载记录。'), openBtn);
      restoreFocus();
      return;
    }

    const counts = workStatsById.get(workId) || {};
    const plays = playLabel ? metaPlayCounts.get(metaPlayAliases.get(workId) || workId)?.count : counts.plays;
    const stats = make('dl', 'stats');
    // Large numbers are shortened to fit; the exact one is in the tooltip.
    const short = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 });
    const stat = (label, value, share) => {
      if (value == null) return;
      const cell = make('div');
      const figure = make('dd', '', typeof value === 'number' ? (value >= 1e5 ? short.format(value) : metaPlayNumber.format(value)) : String(value));
      figure.title = `${label} ${typeof value === 'number' ? metaPlayNumber.format(value) : value}`;
      cell.append(make('dt', '', label), figure);
      if (typeof share === 'number' && share > 0 && typeof plays === 'number' && plays > 0) cell.append(make('small', '', `${(share / plays * 100).toFixed(share / plays < 0.1 ? 1 : 0)}%`));
      stats.append(cell);
    };
    stat(platformId === 'x' ? '浏览' : '播放', plays);
    stat('点赞', counts.likes, counts.likes);
    stat('评论', counts.comments, counts.comments);
    if (!result) {
      card.append(stats, openBtn);
      restoreFocus();
      return;
    }

    // Which work this is: cover, caption, then the time.
    const about = make('div', 'about');
    if (counts.cover) {
      const cover = make('img', 'cover');
      cover.alt = '';
      cover.referrerPolicy = 'no-referrer';
      cover.addEventListener('error', () => cover.remove());
      cover.src = counts.cover;
      about.append(cover);
    }
    const facts = make('div', 'facts');
    if (counts.title) {
      const title = make('p', 'title', counts.title);
      title.title = counts.title;
      facts.append(title);
    }
    const dateLine = make('time', 'timecode', result.dateTimeStr);
    dateLine.dateTime = result.dateTimeStr.replace(' ', 'T');
    dateLine.title = `时间来源：${result.source}`;
    const rate = idCache.has(workId) || platformId !== 'instagram' ? hourlyPlays(workId, result.unix) : '';
    const since = make('p', 'since', relative);
    if (rate) {
      const pace = make('span', 'pace', rate);
      pace.title = '发布以来平均每小时的播放量';
      since.append(pace);
    }
    facts.append(dateLine, since);
    about.append(facts);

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
          dlBtn.style.setProperty('--done', `${percent}%`);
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
        dlBtn.style.removeProperty('--done');
        dlBtn.disabled = false;
        if (pendingRenderResult) {
          const next = pendingRenderResult;
          pendingRenderResult = null;
          renderBadge(next);
        }
      }, 1800);
    });

    dlBtn.dataset.action = 'download';
    card.append(about);
    const author = authorFor(workId, result.url);
    if (author) {
      const key = author.handle || author.name;
      const open = openAuthors.has(key);
      const box = make('div', 'author');
      const top = make('div', 'author-top');
      const who = make('b', '', author.name || author.handle);
      who.title = [author.name, author.handle].filter(Boolean).join(' ');
      top.append(who);
      if (author.bio || author.joined || author.place) {
        const more = button('author', 'more', open ? '收起' : '展开');
        more.append(drawIcon(open ? 'expand' : 'fold', 12));
        more.setAttribute('aria-expanded', String(open));
        more.addEventListener('click', () => { if (open) openAuthors.delete(key); else openAuthors.add(key); redraw(); });
        top.append(more);
      }
      box.append(top, open ? authorLine(author, true, 13) : authorLine({ followers: author.followers, following: author.following }, false, 13));
      if (open && author.bio) box.append(make('p', 'bio', author.bio));
      card.append(box);
    }
    if (stats.children.length) card.append(stats);
    const deeds = make('div', 'deeds');
    openBtn.firstChild.textContent = '工作台';
    deeds.append(dlBtn, openBtn);
    card.append(deeds);
    restoreFocus();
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
      if (currentPlatform === 'instagram') loadProfilePages();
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
      // An Instagram profile is not a work; its pages are read by the card queue.
      if (currentPlatform !== 'instagram' || !FBIGParser.profileKey(location.href)) fallbackFetchCurrentUrl(location.href);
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
    if (added) schedulePlatformCards();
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
