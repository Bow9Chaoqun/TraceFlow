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
  // Words, numbers and relative times in the language TraceFlow uses. extension/content.js (same isolated world)
  // provides them once its catalogue is loaded; until then, and without it, the Chinese original is shown.
  const words = () => globalThis.traceflowText;
  const tr = (key, params) => words()?.tr(key, params) ??
    key.replace(/§.*$/, '').replace(/\{(\w+)\}/g, (mark, name) => params?.[name] ?? mark);
  const relativeTime = (date) => words()?.ago(date, FBIGParser.formatRelativeTime(date)) ?? FBIGParser.formatRelativeTime(date);
  const localize = (text) => words()?.localize(text) ?? text;
  const uiLanguage = () => words()?.lang() || 'zh-CN';
  const numberFormats = new Map();
  const numbers = () => {
    const key = uiLanguage();
    if (!numberFormats.has(key)) numberFormats.set(key, new Intl.NumberFormat(key));
    return numberFormats.get(key);
  };
  const compactNumber = { format: (value) => FBIGParser.formatCount(value, uiLanguage()) };
  const fullNumber = { format: (value) => numbers().format(value) };
  const metaCardBadges = new Map();
  const fetchedFallbackUrls = new Set();
  const recordedUrls = new Set();
  const recordingUrls = new Set();

  let lastUrl = location.href;
  let lastTikTokId = null;
  let lastXId = null;
  let lastMetaId = null;
  let lastDouyinId = null;
  let lastKuaishouId = null;
  let lastResult = null;
  let dismissedForUrl = null;
  let scanTimer = null;
  let collectedCount = null;
  let autoCollectEnabled = true;
  let isDownloading = false;
  let pendingRender = null; // { result } that arrived during a download

  (async () => {
    try {
      const data = await chrome.storage?.local?.get([AUTO_COLLECT_KEY, COLLECTED_KEY]);
      collectedCount = data?.[COLLECTED_KEY]?.length || 0;
      autoCollectEnabled = data?.[AUTO_COLLECT_KEY] !== false;
      if (lastResult || document.getElementById(BADGE_ID)) renderBadge(lastResult);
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
      if (lastResult || document.getElementById(BADGE_ID)) renderBadge(lastResult);
    }
    if (changes[AUTO_COLLECT_KEY]) {
      autoCollectEnabled = changes[AUTO_COLLECT_KEY].newValue !== false;
      if (lastResult || document.getElementById(BADGE_ID)) renderBadge(lastResult);
      if (lastResult && autoCollectEnabled) recordResult(lastResult);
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
    if (visibleLink?.href && fillsScreen(visibleLink)) {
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
    const visibleVideo = findMostVisibleElement(document.querySelectorAll('article video, article a[href*="/photo/"] img'));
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

  // In a grid of covers no work is the open one; previews that start under the pointer must not take over the panel.
  function fillsScreen(element) {
    const box = element.closest('[data-e2e="recommend-list-item-container"], article, [id^="xgwrapper-"]') || element;
    return Math.max(element.getBoundingClientRect().height, box.getBoundingClientRect().height) >= innerHeight * 0.45;
  }

  // Lists of covers have no current work, however large a cover is. In the feed a work counts once it has
  // stayed for a moment, so that scrolling past several does not make the panel jump between them.
  const steadyTikTok = { page: '', shown: undefined, next: null, since: 0 };
  function detectActiveTikTokContext() {
    const directId = FBIGParser.extractTargetId(location.href);
    if (directId) {
      return { id: directId, url: location.href };
    }
    if (/^\/(?:[a-z]{2}(?:-[A-Za-z]+)?\/)?(?:explore|search|tag|music|discover|channel|shop|@[\w.]+)(?:\/|$)/.test(location.pathname)) return null;
    return steadyWork(findActiveTikTokWork());
  }
  function steadyWork(found) {
    if (steadyTikTok.page !== location.pathname || steadyTikTok.shown === undefined) {
      Object.assign(steadyTikTok, { page: location.pathname, shown: found || undefined, next: null });
      return found;
    }
    if (found?.id === steadyTikTok.shown.id) {
      steadyTikTok.next = null;
      return steadyTikTok.shown;
    }
    // Between two works nothing may be found for a while: the last one stays.
    if (!found) return steadyTikTok.shown;
    if (steadyTikTok.next !== found.id) Object.assign(steadyTikTok, { next: found.id, since: Date.now() });
    if (Date.now() - steadyTikTok.since < 700) return steadyTikTok.shown;
    Object.assign(steadyTikTok, { shown: found, next: null });
    return found;
  }

  // On the Instagram and Facebook home feeds: the post across the middle of the screen.
  function detectActiveMetaContext() {
    if (!supportsMetaPlayCounts || FBIGParser.extractTargetId(location.href) || !/^\/(?:home\.php|watch\/?)?$/.test(location.pathname)) return null;
    let found = null;
    for (const [post, id] of feedPosts) {
      if (!post.isConnected || !id || !idCache.has(id) || metaPlatform === 'facebook' && !facebookVideos.has(id)) continue;
      const { top, bottom } = post.getBoundingClientRect();
      if (top <= innerHeight / 2 && bottom >= innerHeight / 2) {
        found = { id, url: metaPlatform === 'instagram' ? `https://www.instagram.com/p/${id}/` : `https://www.facebook.com/reel/${id}` };
      }
    }
    return steadyWork(found);
  }

  function findActiveTikTokWork() {
    const candidates = document.querySelectorAll(
      '[data-e2e="recommend-list-item-container"], article, video, [id^="xgwrapper-"], img[src*="photomode"], a[href*="/photo/"], a[href*="/video/"]'
    );
    const activeEl = findMostVisibleElement(candidates);
    if (!activeEl || !fillsScreen(activeEl)) return null;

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

  // Author, plays, likes and comments go into the record as far as the page has them. They often arrive a moment
  // after the time does; then they are added to that same record. Nothing is asked for.
  const collectedNumbers = new Map(); // canonical URL -> { url, at: which record, known: what it has }
  function numbersOf(result) {
    const id = String(result.targetId || FBIGParser.extractTargetId(result.url || location.href) || '');
    const stats = workStatsById.get(id) || {};
    const values = { author: authorName(id, result.url), plays: playsOf(id), likes: stats.likes, comments: stats.comments };
    return Object.fromEntries(Object.entries(values).filter(([, value]) => value != null && value !== ''));
  }
  function addNumbers(canonUrl, result) {
    const record = collectedNumbers.get(canonUrl);
    const numbers = numbersOf(result);
    const fresh = Object.fromEntries(Object.entries(numbers).filter(([key]) => record.known[key] == null));
    if (!Object.keys(fresh).length) return;
    record.known = { ...fresh, ...record.known };
    chrome.runtime.sendMessage({ type: 'ADD_COLLECTED_NUMBERS', url: record.url, at: record.at, numbers: fresh }).catch(() => {});
  }

  async function recordResult(result) {
    if (!chrome.runtime?.id) return;
    const canonUrl = FBIGParser.canonicalizePostUrl(result?.url || '');
    if (autoCollectEnabled && canonUrl && collectedNumbers.has(canonUrl)) addNumbers(canonUrl, result);
    if (!autoCollectEnabled || !result || !canonUrl || recordedUrls.has(canonUrl) || recordingUrls.has(canonUrl)) return;
    if (!FBIGParser.extractTargetId(result.url) && !result.url.includes('fb.watch')) return;
    recordingUrls.add(canonUrl);
    const numbers = numbersOf(result);
    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'RECORD_COLLECTED',
        // The caption says what the work is; the page's own title is often only the site's name.
        result: { ...result, url: FBIGParser.savedUrl(result.url), title: captionOf(result) || document.title, ...numbers }
      });
      if (resp?.ok) {
        if (resp.saved) {
          recordedUrls.add(canonUrl);
          collectedNumbers.set(canonUrl, { url: FBIGParser.savedUrl(result.url), at: resp.at, known: numbers });
          addNumbers(canonUrl, result); // what came in while the record was being written
        }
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

  // Notes the page has loaded in full, for downloading them without asking the site again.
  const xiaohongshuNotes = new Map();
  const xiaohongshuBlocks = (text) => FBIGParser.parseJsonBlocksFromText(/^\s*window\.__INITIAL_STATE__/.test(text) ? `<script>${text}</script>` : text);
  function indexXiaohongshuNotes(text) {
    if (!/masterUrl|master_url|imageList|image_list|originVideoKey|origin_video_key/.test(text)) return;
    const stack = xiaohongshuBlocks(text);
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      for (const value of Object.values(node)) if (value && typeof value === 'object') stack.push(value);
      const card = node.note_card || node.noteCard;
      const note = card || node;
      const id = note.noteId || note.note_id || card && node.id;
      const images = note.imageList || note.image_list;
      const video = FBIGParser.xiaohongshuVideo(note);
      if (!/^[\da-f]{24}$/i.test(id || '') || !(video || note.type !== 'video' && images?.length)) continue;
      xiaohongshuNotes.set(id, { noteId: id, type: video ? 'video' : note.type, title: note.title || note.display_title || note.displayTitle, desc: note.desc, time: note.time, common: FBIGParser.xiaohongshuVideo(note, true), playing: video, imageList: images });
    }
  }

  // Last resort: what the player of the open note is loading. Only when that is clear, one video since the note was opened.
  const xiaohongshuLoads = []; // { url, at }
  let xiaohongshuOpened = 0;
  if (FBIGParser.detectPlatform(location.href) === 'xiaohongshu') {
    try {
      new PerformanceObserver((list) => {
        for (const { name, startTime } of list.getEntries()) {
          if (/^https?:\/\/[\w.-]+\.xhscdn\.com\/[^?]*(?:\.mp4|\/stream\/)/.test(name)) xiaohongshuLoads.push({ url: name.replace(/^http:/, 'https:'), at: startTime });
        }
        xiaohongshuLoads.splice(0, xiaohongshuLoads.length - 200);
      }).observe({ type: 'resource', buffered: true });
    } catch { /* The note's own data is the usual way. */ }
    window.addEventListener('traceflow-url-change', () => { xiaohongshuOpened = performance.now(); });
  }
  function playingXiaohongshuNote(id) {
    if (FBIGParser.extractTargetId(location.href) !== id) return null;
    const player = findMostVisibleElement(document.querySelectorAll('video'));
    if (!player) return null;
    const direct = [player.currentSrc, ...Array.from(player.querySelectorAll('source'), (source) => source.src)].find((src) => /^https:\/\/[\w.-]+\.xhscdn\.com\//.test(src || ''));
    const loads = new Map(xiaohongshuLoads.filter(({ at }) => at >= xiaohongshuOpened).map(({ url }) => [new URL(url).pathname, url]));
    const playing = direct || (loads.size === 1 ? [...loads.values()][0] : null);
    return playing && { noteId: id, type: 'video', title: workStatsById.get(id)?.title || '', time: idCache.get(id)?.unix, playing };
  }

  // Who is signed in on Xiaohongshu ("user/me"), and the numbers shown on that person's own page. Nothing is asked
  // for: followers are known once the own page has been opened, and are remembered on this computer.
  const XIAOHONGSHU_ME_KEY = 'xiaohongshu_me'; // { id, at, info }
  let xiaohongshuMe = null;
  function indexXiaohongshuAccount(text) {
    if (!/red_id|redId|basicInfo|basic_info/.test(text)) return false;
    let changed = false;
    const stack = xiaohongshuBlocks(text);
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      for (const value of Object.values(node)) if (value && typeof value === 'object') stack.push(value);
      if (node.guest === false && typeof node.nickname === 'string' && node.nickname && /^[\da-f]{24}$/i.test(node.user_id || '')) {
        const picture = node.images || node.imageb;
        const next = { name: node.nickname.slice(0, 60), key: node.user_id, avatar: /^https?:\/\//.test(picture || '') ? picture.replace(/^http:/, 'https:') : '' };
        if (pageAccount?.key !== next.key || pageAccount.name !== next.name) { pageAccount = next; changed = true; }
        const known = xiaohongshuMe?.id === next.key ? xiaohongshuMe.info : null;
        const own = { ...known, name: next.name, ...(node.red_id ? { handle: String(node.red_id) } : {}), ...(node.desc ? { bio: node.desc } : {}) };
        if (JSON.stringify(authors.get(next.key)) !== JSON.stringify(own)) { authors.set(next.key, own); changed = true; }
      }
    }
    // A profile page names its owner in the address; its data does not repeat the number.
    const viewed = /^\/user\/profile\/([\da-f]{24})/i.exec(location.pathname)?.[1];
    if (!viewed) return changed;
    for (const [, info] of FBIGParser.workAuthors(text, 'xiaohongshu')) {
      if (viewed === pageAccount?.key && info.name !== pageAccount.name) continue;
      authors.set(viewed, info);
      changed = true;
      if (viewed === pageAccount?.key) {
        xiaohongshuMe = { id: viewed, at: Date.now(), info };
        chrome.storage?.local?.set({ [XIAOHONGSHU_ME_KEY]: xiaohongshuMe }).catch(() => {});
      }
    }
    return changed;
  }

  // Douyin sends followers and plays with some answers and leaves them out of others. What has been seen is kept on
  // this computer, so that it does not vanish with a reload: plays for a day, followers for a week.
  const DOUYIN_SEEN_KEY = 'douyin_seen'; // { authors: { key: [at, info] }, plays: { id: [at, count] } }
  const douyinSeen = { authors: {}, plays: {} };
  let douyinSaving = null;
  const freshDouyin = (records, days, most) => Object.fromEntries(Object.entries(records || {})
    .filter(([, record]) => Date.now() - record?.[0] < days * 86400000).sort((a, b) => a[1][0] - b[1][0]).slice(-most));
  function rememberDouyin(kind, key, value) {
    douyinSeen[kind][key] = [Date.now(), value];
    douyinSaving ??= setTimeout(async () => {
      douyinSaving = null;
      try {
        const saved = (await chrome.storage.local.get(DOUYIN_SEEN_KEY))[DOUYIN_SEEN_KEY] || {};
        await chrome.storage.local.set({ [DOUYIN_SEEN_KEY]: {
          authors: freshDouyin({ ...saved.authors, ...douyinSeen.authors }, 7, 500), plays: freshDouyin({ ...saved.plays, ...douyinSeen.plays }, 1, 1000) } });
      } catch { /* Only means that a reload shows less. */ }
    }, 1500);
  }
  if (FBIGParser.detectPlatform(location.href) === 'douyin') chrome.storage?.local?.get(DOUYIN_SEEN_KEY).then((data) => {
    for (const [key, [, info]] of Object.entries(freshDouyin(data?.[DOUYIN_SEEN_KEY]?.authors, 7, 500))) authors.set(key, { ...info, ...authors.get(key) });
    for (const [id, [, plays]] of Object.entries(freshDouyin(data?.[DOUYIN_SEEN_KEY]?.plays, 1, 1000))) workStatsById.set(id, { plays, ...workStatsById.get(id) });
    scheduleScan(150);
    schedulePlatformCards();
  }).catch(() => {});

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
      if (platform === 'douyin' && info.followers) rememberDouyin('authors', key, info);
    }
    if (platform === 'instagram') for (const [name, number] of FBIGParser.instagramUserIds(text)) instagramUsers.set(name, number);
    if (platform === 'xiaohongshu') {
      if (indexXiaohongshuAccount(text)) changed = true;
      indexXiaohongshuNotes(text);
    }
    for (const [workId, next] of FBIGParser.workStats(text, platform)) {
      const known = workStatsById.get(workId) || {};
      // A new text without a long version: the old long one no longer belongs to it.
      if (next.title != null && next.title !== known.title && next.caption == null && known.caption != null) { delete known.caption; changed = true; }
      for (const key of ['plays', 'likes', 'comments', 'title', 'caption', 'cover']) {
        if (next[key] == null || next[key] === known[key]) continue;
        // An exact count beats the shortened one shown in lists.
        if (typeof known[key] === 'number' && typeof next[key] === 'string') continue;
        known[key] = next[key];
        changed = true;
      }
      workStatsById.set(workId, known);
      if (platform === 'douyin' && next.plays) rememberDouyin('plays', workId, next.plays);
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
  let feedPosts = new Map(); // post element -> work ID
  const instagramPages = new Map();
  const instagramUsers = new Map(); // username -> account number
  // Only whether someone is signed in, and as whom; Instagram sets this cookie for its own pages to read.
  const instagramViewer = metaPlatform === 'instagram' ? /(?:^|;\s*)ds_user_id=(\d+)/.exec(document.cookie)?.[1] || null : null;
  const instagramQueue = new Map(); // path -> distance from the screen; the nearest is read first
  const INSTAGRAM_DATES_KEY = 'instagram_dates';
  const instagramRunning = { work: 0, author: 0 };
  let instagramTimes = [];
  let instagramBlocked = false;

  // Facebook posts name their author but say nothing about them. The author's public "Videos" tab has the
  // followers and the latest videos' plays; it is read without the visitor's account, once a day per author.
  const facebookPages = new Map();
  const facebookQueue = [];
  let facebookBusy = false;
  let facebookRefusals = 0;
  const facebookTries = new Map();
  function facebookPostAuthor(article) {
    for (const link of article.querySelectorAll('h2 a[href], h3 a[href], h4 a[href]')) {
      const key = FBIGParser.profileKey(link.href)?.split('/')[1];
      if (key) return key;
    }
    return '';
  }
  function facebookPlayerAuthor() {
    let box = findMostVisibleElement(document.querySelectorAll('video'));
    for (let depth = 0; box && depth < 14; depth++, box = box.parentElement) {
      const names = new Set(Array.from(box.querySelectorAll('h2 a[href], h3 a[href], h4 a[href]'), (link) => FBIGParser.profileKey(link.href)).filter(Boolean));
      if (names.size) return names.size === 1 ? [...names][0].split('/')[1] : '';
    }
    return '';
  }
  async function requestFacebookAuthor(author) {
    if (facebookPages.has(author) || facebookPages.size >= 300) return;
    facebookPages.set(author, 'waiting');
    facebookQueue.push(author);
    if (facebookBusy) return;
    facebookBusy = true;
    await instagramDatesLoaded;
    while (facebookQueue.length && facebookRefusals < 5 && chrome.runtime?.id) {
      const next = facebookQueue.shift();
      if (authors.has(next)) continue;
      try {
        const path = /^\d+$/.test(next) ? `/profile.php?id=${next}&sk=videos` : `/${next}/videos/`;
        const response = await fetch(path, { credentials: 'omit', headers: { Accept: 'text/html,application/xhtml+xml' }, signal: AbortSignal.timeout(15000) });
        // Private people have no public page: that ends in a sign-in page, and so does being refused.
        const refused = !response.ok || /\/(?:login|checkpoint)/.test(response.url);
        facebookRefusals = response.status === 429 ? 5 : refused ? facebookRefusals + 1 : 0;
        const page = refused ? null : FBIGParser.facebookPage(await response.text());
        if (page) {
          // The same page can be linked by name and by number: both then share one entry and its works.
          const twin = page.works.map(({ id }) => authorOfWork.get(id)).find((key) => key && key !== next && authors.get(key)?.name === page.info.name);
          const same = Boolean(twin);
          authors.set(next, same ? authors.get(twin) : { ...page.info, ...(/^\d+$/.test(next) ? {} : { handle: '@' + next }) });
          for (const { id, plays, unix, likes } of page.works) {
            if (!same) authorOfWork.set(id, next);
            if (!metaPlayCounts.has(id)) metaPlayCounts.set(id, { count: plays, priority: 1 });
            if (!idCache.has(id)) idCache.set(id, FBIGParser.formatDateResult(unix, '作品发布时间 (ID匹配)'));
            if (likes != null) workStatsById.set(id, { ...workStatsById.get(id), likes });
          }
          if (!same) rememberAuthor(next);
          scheduleMetaCards();
          scheduleScan(150);
        }
        facebookPages.set(next, 'done');
      } catch {
        // Offline or slow says nothing about the author: try again a little later, three times at most.
        const tries = (facebookTries.get(next) || 0) + 1;
        facebookTries.set(next, tries);
        if (tries < 3) setTimeout(() => { facebookPages.delete(next); scheduleMetaCards(); }, 6000 * tries);
        else facebookPages.set(next, 'done');
      }
      scheduleScan(150);
      if (facebookQueue.length) await sleep(1500);
    }
    facebookBusy = false;
  }

  // Who posted a feed post: the first profile link in its header.
  function instagramPostAuthor(article) {
    for (const link of article.querySelectorAll('a[href^="/"]')) {
      const name = /^\/([\w.]{2,30})\/$/.exec(link.getAttribute('href'))?.[1];
      if (name && FBIGParser.profileKey(link.href)) return name.toLowerCase();
    }
    return '';
  }
  // Lists give photos no likes or comments; those come with the work itself. Hidden likes leave only comments.
  const instagramPhotos = new Set();
  const lacksPhotoStats = (id) => instagramPhotos.has(id) && !instagramVideoAuthors.has(id) && !workStatsById.has(id);
  const instagramLacks = (id) => !idCache.has(id) || lacksPhotoStats(id) || instagramVideoAuthors.has(id) && !metaPlayCounts.has(id);
  // Instagram answers "wait a few minutes" now and then. That is a pause, not the end: the rest waits and goes on by itself.
  let instagramPausedUntil = 0;
  let instagramPauses = 0;
  const instagramPaused = () => Date.now() < instagramPausedUntil;
  const instagramRetries = new Map(); // path -> { tries, at }

  function requestInstagramPage(path, distance = 0) {
    if (instagramBlocked || Date.now() < instagramRetries.get(path)?.at) return;
    if (instagramPages.get(path) === 'waiting') {
      if (instagramQueue.has(path) && !(instagramQueue.get(path) < 0)) instagramQueue.set(path, distance);
      return;
    }
    if (instagramPages.has(path) || instagramPages.size >= 400) return;
    instagramPages.set(path, 'waiting');
    instagramQueue.set(path, distance);
    // Single works are small answers, authors are whole pages: neither waits for the other.
    if (instagramWork(path)) { runInstagramQueue('work', 1); } else runInstagramQueue('author', 1);
  }
  const instagramWork = (path) => /^\/p\/([\w-]+)\/$/.exec(path)?.[1];
  // What has been scrolled past before its turn came gives up its place; it is asked for again on return.
  function dropInstagramRequests(wanted) {
    for (const path of instagramQueue.keys()) {
      if (wanted.has(path) || instagramQueue.get(path) < 0) continue;
      instagramQueue.delete(path);
      instagramPages.delete(path);
    }
  }
  function nextInstagramPage(kind) {
    let next = null;
    for (const [path, distance] of instagramQueue) {
      if (Boolean(instagramWork(path)) === (kind === 'work') && (next === null || distance < instagramQueue.get(next))) next = path;
    }
    if (next !== null) instagramQueue.delete(next);
    return next;
  }
  // One request at a time for the whole page, at least a second apart, and only while the page is looked at.
  let instagramTurn = Promise.resolve();
  let instagramLast = 0;
  function instagramSlot() {
    const turn = instagramTurn.then(async () => {
      instagramTimes = instagramTimes.filter((time) => Date.now() - time < 60000);
      const gap = instagramPauses ? 4000 : instagramTimes.length < 25 ? 1200 : 2500;
      await sleep(Math.max(0, instagramLast + gap - Date.now()));
      while (document.hidden && chrome.runtime?.id) await sleep(1000);
      instagramLast = Date.now();
      instagramTimes.push(instagramLast);
    });
    instagramTurn = turn;
    return turn;
  }
  const INSTAGRAM_PAUSE_KEY = 'instagram_pause'; // { until, count }
  const INSTAGRAM_LONGEST_PAUSE = 3600000;
  function knowInstagramPause({ until, count } = {}) {
    // Never longer than a pause can last, in case the clock was changed.
    instagramPausedUntil = Math.max(instagramPausedUntil, Math.min(Number(until) || 0, Date.now() + INSTAGRAM_LONGEST_PAUSE));
    instagramPauses = Math.max(instagramPauses, Number(count) || 0);
  }
  function pauseInstagram() {
    if (instagramPaused()) return;
    // Every new refusal within a few hours doubles the wait: 5, 10, 20, 40, 60 minutes.
    if (Date.now() - instagramPausedUntil > 3 * 3600000) instagramPauses = 0;
    instagramPausedUntil = Date.now() + Math.min(INSTAGRAM_LONGEST_PAUSE, 300000 * 2 ** instagramPauses++);
    // Other tabs and the next page load wait as well.
    chrome.storage?.local?.set({ [INSTAGRAM_PAUSE_KEY]: { until: instagramPausedUntil, count: instagramPauses } }).catch(() => {});
    scheduleMetaCards();
    scheduleScan(150);
    setTimeout(() => { scheduleMetaCards(); scheduleScan(150); }, instagramPausedUntil - Date.now() + 100);
  }
  if (metaPlatform === 'instagram') chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'local' && changes[INSTAGRAM_PAUSE_KEY]?.newValue) knowInstagramPause(changes[INSTAGRAM_PAUSE_KEY].newValue);
  });

  // Asks for one page or one work the way Instagram's own pages do. Returns its text, '' when there is
  // nothing there, or null when it could not be read now.
  async function readInstagram(path, headers) {
    if (instagramPaused()) return null;
    await instagramSlot();
    // The answer to the request before this one may have asked for a check: then this one is not sent.
    if (instagramBlocked) return '';
    if (instagramPaused()) return null;
    let response;
    try {
      response = await fetch(path, { credentials: 'include', headers, signal: AbortSignal.timeout(15000) });
      if (response.status === 429 || response.status === 401) {
        pauseInstagram();
        return null;
      }
      const refused = /\/accounts\/login/.test(response.url);
      // A page that wants a check or a sign-in means stop; a data address that does is only that address.
      if (refused && instagramViewer && !path.startsWith('/api/')) {
        pauseInstagram();
        return null;
      }
      if (/\/(?:challenge|checkpoint)/.test(response.url) || refused && !path.startsWith('/api/')) instagramBlocked = true;
      if (instagramBlocked || refused) return '';
      if (response.status >= 500) return null;
      if (!response.ok) return '';
      const text = await response.text();
      return text;
    } catch {
      return null;
    }
  }

  let instagramHtmlPages = 0;
  // Both readers return false when the answer has to be asked for again.
  async function readInstagramWork(id) {
    const media = FBIGParser.instagramMediaId(id);
    if (instagramViewer && media) {
      const text = await readInstagramData('work', `/api/v1/media/${media}/info/`);
      if (text === null) return false;
      if (text) {
        if (idCache.has(id)) rememberInstagramDate(id);
        return true;
      }
    }
    // The page has the time but no play count.
    if (!instagramBlocked && (!idCache.has(id) || lacksPhotoStats(id)) && instagramHtmlPages++ < 150) {
      const text = await readInstagram(`/p/${id}/`, { Accept: 'text/html' });
      if (text === null) return false;
      indexInstagram(text);
    }
    if (idCache.has(id)) rememberInstagramDate(id);
    return true;
  }
  function indexInstagram(text) {
    if (!text) return;
    indexMetaPlayCounts(text, 'instagram', false);
    indexPayload(text);
  }

  // Signed out, an author's page has the followers and the latest plays. Signed in it has neither (they load
  // when the pointer rests on the avatar), so then the same details are asked for directly.
  // One work or person can be private or gone. Only an address that fails for several in a row is given up.
  const instagramFailures = {};
  async function readInstagramData(kind, path) {
    if (instagramBlocked || instagramFailures[kind] >= 5) return '';
    const text = await readInstagram(path, { 'X-IG-App-ID': '936619743392459', 'X-Requested-With': 'XMLHttpRequest' });
    if (text === null) return null;
    if (!/^\s*\{/.test(text)) { instagramFailures[kind] = (instagramFailures[kind] || 0) + 1; return ''; }
    instagramFailures[kind] = 0;
    indexInstagram(text);
    return text;
  }
  const instagramListed = new Set();
  // An author's grid has no times. The author's list has them for many works in one answer, so on a profile the list
  // is read further down as the visitor scrolls, instead of asking for every work by itself.
  // author -> { next: where the list goes on, null at its end; oldest: the last work it has reached; pages }
  const instagramFeeds = new Map();
  const INSTAGRAM_FEED_PAGES = 15;
  let instagramGrid = ''; // whose works or reels tab is shown, also behind an opened work
  const instagramNumber = (id) => { try { return BigInt(FBIGParser.instagramMediaId(id)); } catch { return null; } };
  function followInstagramFeed(author, text) {
    const feed = instagramFeeds.get(author) || { next: '', oldest: null, pages: 0 };
    let data = null;
    try { data = JSON.parse(text); } catch { /* Not a list: the works are asked for one by one. */ }
    feed.pages += 1;
    feed.next = data?.more_available && data.next_max_id && feed.pages < INSTAGRAM_FEED_PAGES ? String(data.next_max_id) : null;
    const dates = {};
    for (const item of Array.isArray(data?.items) ? data.items : []) {
      const number = item?.code && instagramNumber(item.code);
      if (!number) continue;
      if (idCache.has(item.code)) dates[item.code] = idCache.get(item.code).unix;
      // Pinned works come first whatever their age.
      if (!item.timeline_pinned_user_ids?.length && (feed.oldest === null || number < feed.oldest)) feed.oldest = number;
    }
    instagramFeeds.set(author, feed);
    if (Object.keys(dates).length) rememberInstagramDates(dates);
  }
  // The address of the part of the list that should have this work, or '' when the list will not have it.
  function instagramFeedFor(author, id) {
    if (!instagramViewer || !author) return '';
    const feed = instagramFeeds.get(author) || { next: '', oldest: null };
    const number = instagramNumber(id);
    if (feed.next === null || !number || feed.oldest !== null && number >= feed.oldest) return '';
    return `/${author}/feed/${feed.next}`;
  }
  async function readInstagramFeed(author, from) {
    const text = await readInstagramData('list', `/api/v1/feed/user/${author}/username/?count=33${from ? `&max_id=${encodeURIComponent(from)}` : ''}`);
    if (text === null) return false;
    followInstagramFeed(author, text);
    return true;
  }
  async function readInstagramAuthor(path) {
    const author = /^\/([\w.]+)\/reels\/$/.exec(path)?.[1].toLowerCase();
    const claim = (source) => {
      for (const [id, entry] of FBIGParser.metaVideoPlayCounts(source || '', 'instagram')) if (entry) authorOfWork.set(id, author);
    };
    let complete = true;
    const seen = (text) => { if (text === null) complete = false; return text; };
    if (author && instagramViewer) {
      const details = async () => {
        const number = instagramUsers.get(author);
        if (number) seen(await readInstagramData('info', `/api/v1/users/${number}/info/`));
        if (complete && !authors.has(author)) seen(await readInstagramData('profile', `/api/v1/users/web_profile_info/?username=${author}`));
        scheduleMetaCards();
      };
      const latest = async () => {
        let text = seen(await readInstagramData('latest', `/api/v1/feed/user/${author}/username/?count=12`));
        const number = instagramUsers.get(author);
        if (text === '' && number) text = seen(await readInstagramData('feed', `/api/v1/feed/user/${number}/?count=12`));
        claim(text);
        if (text && !instagramFeeds.has(author)) followInstagramFeed(author, text);
        // A work that is not among them need not wait for the followers.
        instagramListed.add(author);
        scheduleMetaCards();
      };
      // Plays first, followers second.
      await Promise.all([latest(), details()]);
      // The number may have come with the works only.
      if (complete && !authors.has(author) && instagramUsers.has(author)) await details();
      if (!complete) return false;
    }
    if (!author || !authors.has(author)) {
      const text = seen(await readInstagram(path, { Accept: 'text/html' }));
      if (text === null) return false;
      indexInstagram(text);
      if (author) claim(text);
    }
    if (author && author !== pageAccount?.key) rememberAuthor(author);
    if (author && (author === pageAccount?.key || author === FBIGParser.profileKey(location.href)?.split('/')[1])) scheduleScan(150);
    return true;
  }

  // The signed-in account's own numbers, for the panel. They are kept in memory only.
  let myAccountAsked = false;
  async function loadMyAccount() {
    if (!instagramViewer) return;
    if (myAccountAsked) {
      // Asked before but not answered, for example during a pause: ask again.
      if (pageAccount?.key && !authors.has(pageAccount.key)) requestInstagramPage(`/${pageAccount.key}/reels/`, -1);
      return;
    }
    myAccountAsked = true;
    if (!readAccount('instagram')) {
      const text = await readInstagramData('info', `/api/v1/users/${instagramViewer}/info/`);
      if (text === null) {
        myAccountAsked = false;
        setTimeout(scheduleScan, Math.max(5000, instagramPausedUntil - Date.now()));
        return;
      }
      try {
        const user = JSON.parse(text).user;
        if (user?.username) pageAccount = { name: user.username, key: user.username.toLowerCase(), avatar: /^https:\/\//.test(user.profile_pic_url || '') ? user.profile_pic_url : '' };
      } catch { return; }
    }
    if (!pageAccount?.key) return;
    instagramUsers.set(pageAccount.key, instagramViewer);
    requestInstagramPage(`/${pageAccount.key}/reels/`, -1);
    scheduleScan(150);
  }

  async function runInstagramQueue(kind, limit) {
    if (instagramRunning[kind] >= limit) return;
    instagramRunning[kind] += 1;
    await instagramDatesLoaded;
    while (!instagramBlocked && chrome.runtime?.id) {
      if (instagramPaused() && instagramQueue.size) { await sleep(1000); continue; }
      const path = nextInstagramPage(kind);
      if (path === null) break;
      const work = instagramWork(path);
      const needed = work ? instagramLacks(work) : instagramHtmlPages++ < 150;
      let read = true;
      // Pages embed their data only when HTML is asked for.
      const list = /^\/([\w.]+)\/feed\/(.*)$/.exec(path);
      if (needed) read = await (work ? readInstagramWork(work) : list ? readInstagramFeed(list[1], list[2]) : readInstagramAuthor(path)).catch(() => false);
      const tries = (instagramRetries.get(path)?.tries || 0) + 1;
      if (read || tries > 4) {
        instagramPages.set(path, 'done');
        instagramRetries.delete(path);
      } else {
        const at = Math.max(instagramPausedUntil, Date.now() + 5000 * tries);
        instagramRetries.set(path, { tries, at });
        instagramPages.delete(path);
        setTimeout(() => { scheduleMetaCards(); scheduleScan(); }, at - Date.now() + 50);
      }
      scheduleMetaCards();
    }
    instagramRunning[kind] -= 1;
  }

  // An author's page is kept for a day, so that scrolling past the same people does not read it again.
  const AUTHORS_KEY = `${metaPlatform}_authors`;
  async function rememberAuthor(author) {
    if (!authors.has(author)) return;
    const works = [...authorOfWork].filter(([id, key]) => key === author && typeof metaPlayCounts.get(id)?.count === 'number').slice(-24)
      .map(([id]) => [id, metaPlayCounts.get(id).count, workStatsById.get(id)?.likes ?? null, workStatsById.get(id)?.comments ?? null, idCache.get(id)?.unix ?? null]);
    try {
      const saved = (await chrome.storage.local.get(AUTHORS_KEY))[AUTHORS_KEY] || {};
      delete saved[author];
      const entries = Object.entries({ ...saved, [author]: { at: Date.now(), full: metaPlatform === 'facebook' || works.length >= 3 || !instagramViewer, info: authors.get(author), works } }).slice(-200);
      await chrome.storage.local.set({ [AUTHORS_KEY]: Object.fromEntries(entries) });
    } catch { /* Only costs one more read next time. */ }
  }

  // Publication times never change, so a work's page is read once and not again on the next visit.
  const instagramDatesLoaded = metaPlatform !== 'instagram' && metaPlatform !== 'facebook' ? null : (async () => {
    try {
      const store = await chrome.storage.local.get([INSTAGRAM_DATES_KEY, AUTHORS_KEY, 'instagram_pause']);
      if (metaPlatform === 'instagram') knowInstagramPause(store.instagram_pause);
      for (const [author, entry] of Object.entries(store[AUTHORS_KEY] || {})) {
        if (!(Date.now() - entry?.at < 86400000)) continue;
        if (!authors.has(author)) authors.set(author, entry.info);
        for (const [id, plays, likes, comments, unix] of entry.works || []) {
          authorOfWork.set(id, author);
          if (!metaPlayCounts.has(id)) metaPlayCounts.set(id, { count: plays, priority: 1 });
          if (!workStatsById.has(id)) workStatsById.set(id, { ...(likes != null ? { likes } : {}), ...(comments != null ? { comments } : {}) });
          if (unix && !idCache.has(id)) idCache.set(id, FBIGParser.formatDateResult(unix, '作品发布时间 (ID匹配)'));
        }
        if (!entry.full) continue;
        if (metaPlatform === 'facebook') facebookPages.set(author, 'done');
        else instagramPages.set(`/${author}/reels/`, 'done');
      }
      const saved = store[INSTAGRAM_DATES_KEY] || {};
      for (const [id, unix] of Object.entries(saved)) {
        const date = FBIGParser.formatDateResult(unix, '作品发布时间 (ID匹配)');
        if (date && !idCache.has(id)) idCache.set(id, date);
      }
      scheduleMetaCards();
    } catch { /* The times are read again from the pages. */ }
  })();
  const rememberInstagramDate = (id) => rememberInstagramDates({ [id]: idCache.get(id).unix });
  async function rememberInstagramDates(dates) {
    try {
      const saved = (await chrome.storage.local.get(INSTAGRAM_DATES_KEY))[INSTAGRAM_DATES_KEY] || {};
      const entries = Object.entries({ ...saved, ...dates }).slice(-3000);
      await chrome.storage.local.set({ [INSTAGRAM_DATES_KEY]: Object.fromEntries(entries) });
    } catch { /* Only costs one more read next time. */ }
  }

  function loadProfilePages() {
    const profile = FBIGParser.profileKey(location.href)?.split('/')[1];
    if (!profile) return;
    if (!instagramViewer && /\/reels\/?$/.test(location.pathname)) requestInstagramPage(`/${profile}/`, -1);
    else requestInstagramPage(`/${profile}/reels/`, -1);
  }

  // Until the real time has been read, show the one estimated from the ID, marked with "~". It needs no request
  // and is usually within minutes, but a work uploaded in advance can be published much later.
  // Estimates stay on the card; the collection and the time card use published times only.
  function cardDate(id) {
    const exact = idCache.get(id);
    if (exact) return { ...exact, label: exact.dateTimeStr.slice(0, 16) };
    if (metaPlatform !== 'instagram') return null;
    const estimate = FBIGParser.formatDateResult(FBIGParser.extractInstagramIdUnix(id), '');
    return estimate && { ...estimate, label: '~' + estimate.dateTimeStr.slice(0, 16), dateTimeStr: '~' + estimate.dateTimeStr, estimated: true };
  }

  // Why a time is still an estimate. The clock time does not change while waiting, so the label is not redrawn.
  function estimateNote() {
    if (!instagramPaused()) return tr('按作品编号估算，通常只差几分钟');
    const until = new Date(instagramPausedUntil).toTimeString().slice(0, 5);
    return tr('按作品编号估算，通常只差几分钟。Instagram 暂时限制了读取，{time} 后自动换成准确时间', { time: until });
  }

  // Labels leave out the current year; the full time is in their tooltip.
  const withoutThisYear = (label) => label.replace(new RegExp(`^(~?)${new Date().getFullYear()}-`), '$1');

  // Average plays per hour since publishing, e.g. "3.4K/h". Only from a real time and an exact count.
  function hourlyPlays(id, unix) {
    const count = metaPlayCounts.get(metaPlayAliases.get(id) || id)?.count ?? workStatsById.get(id)?.plays;
    const hours = (Date.now() / 1000 - unix) / 3600;
    if (typeof count !== 'number' || hours < 1 || count / hours < 1) return '';
    return compactNumber.format(count / hours) + '/h';
  }

  function formatMetaPlayCount(id) {
    const count = metaPlayCounts.get(metaPlayAliases.get(id) || id)?.count;
    if (count == null) return '';
    const value = typeof count === 'number' ? fullNumber.format(count) : count;
    return tr('播放量 {value}', { value: value });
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
      display: inline-flex; flex-flow: row wrap; gap: 4px; pointer-events: none; max-width: calc(100% - 12px); box-sizing: border-box;
      color: white; font: 600 12px/18px system-ui, sans-serif; font-variant-numeric: tabular-nums; text-shadow: none;
    }
    /* On a cover: small separate pills, so that the picture stays visible around them.
       No backdrop-filter: it gives every pill its own GPU layer, and long grids then go black while scrolling. */
    a > .traceflow-work-meta > *, .is-tile > * {
      display: inline-flex; align-items: center; gap: 4px; max-width: 100%; box-sizing: border-box; padding: 2px 8px; border-radius: 999px;
      background: rgba(15, 18, 24, .78);
    }
    .traceflow-work-meta svg { flex: none; }
    .traceflow-work-meta svg.saved { color: #4be08a; stroke-width: 3; opacity: 1; }
    .is-post:not(.on-dark) svg.saved { color: #1f8f50; }
    a > .traceflow-work-meta > time { pointer-events: auto; }
    .traceflow-work-meta > * {
      display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    /* In a feed post: one quiet line in the page's own colours, not a box over the picture. */
    .traceflow-work-meta.is-post {
      display: flex; flex-flow: row wrap; align-items: center; gap: 4px 10px; max-width: 100%;
      padding: 8px 4px; border-radius: 0; background: none; color: inherit; font-size: 13px; font-weight: 500;
    }
    .is-post > * { display: inline-flex; align-items: center; gap: 5px; font-variant-numeric: tabular-nums; }
    .is-post svg { flex: none; opacity: .7; }
    .is-post > .traceflow-rate { padding: 1px 9px; border-radius: 999px; font-weight: 700; color: #a8380a; background: rgba(247, 103, 7, .14); }
    a > .traceflow-work-meta {
      position: absolute; top: 6px; left: 6px; z-index: 2;
      inline-size: max-content; max-inline-size: var(--traceflow-meta-width, calc(100% - 12px));
    }
    .is-tile { position: absolute; top: 6px; left: 6px; z-index: 2; flex-flow: row wrap; align-items: center; gap: 2px 6px; max-width: calc(100% - 12px); inline-size: max-content; }
    .is-tile > .traceflow-rate { color: #ffb380; }
    .is-post:not(:first-child) { padding: 2px 0 6px; }
    .on-dark > .traceflow-rate, .on-dark .times.is-high { color: #ff9a4d; }
    .on-dark .times.is-low { color: #6cbcf5; }
    .is-post > .traceflow-rate { pointer-events: auto; cursor: help; }
    .is-post b { font-weight: 700; }
    .traceflow-work-meta.is-post.in-dialog { flex: none; box-sizing: border-box; padding: 8px 16px; }
    .post-author .more { display: flex; align-items: center; gap: 10px; margin-top: 4px; min-width: 0; }
    .post-author .more > a { display: inline-flex; align-items: center; gap: 4px; flex: none; max-width: 45%; color: #1d9bf0; text-decoration: none; }
    .post-author .more > a > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .post-author .more > button { flex: none; }
    .post-author .intro { min-width: 0; opacity: .8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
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
    .times { flex: none; padding: 1px 9px; border-radius: 999px; font-size: 12px; font-weight: 700; background: rgba(128, 140, 150, .2); }
    .times.is-high { color: #a8380a; background: rgba(247, 103, 7, .14); }
    .times.is-low { color: #0b5c99; background: rgba(29, 155, 240, .14); }
    .analysis { display: grid; grid-template-columns: repeat(auto-fit, minmax(88px, 1fr)); gap: 10px 14px; margin: 12px 0 0; padding-top: 12px; border-top: 1px solid rgba(128, 140, 150, .3); }
    .analysis div { min-width: 0; }
    .analysis dt { font-size: 12px; opacity: .7; }
    .analysis dd { margin: 0; font-size: 16px; font-weight: 700; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .analysis small { grid-column: 1 / -1; font-size: 12px; opacity: .65; }
    .post-author .author-line > .times { opacity: 1; max-width: none; }
    .author-card { margin-top: 8px; padding: 12px 14px; border: 1px solid rgba(128, 140, 150, .35); border-radius: 14px; background: rgba(128, 140, 150, .08); cursor: default; }
    .author-card p { margin: 8px 0 0; font-size: 14px; line-height: 1.55; white-space: pre-line; overflow-wrap: anywhere; }
  `;

  // Labels on the works listed by the other sites. They print likes or views on their tiles already,
  // so tiles get what is missing there: the exact time and the hourly pace.

  function authorFor(id, href) {
    const handle = /^\/@?([\w.]+)\//.exec(href ? new URL(href, location.href).pathname : '')?.[1]?.toLowerCase();
    return authors.get(authorOfWork.get(id)) || authors.get(handle) || authors.get(instagramVideoAuthors.get(id)) || null;
  }

  const playsOf = (id) => metaPlayCounts.get(metaPlayAliases.get(id) || id)?.count ?? workStatsById.get(id)?.plays;
  function authorName(id, href) {
    const person = authorFor(id, href);
    return person?.name || person?.handle || authorOfWork.get(id) || '';
  }

  // "2.2万 粉丝 · 279 关注 · 2025 · place · link", in the feed and in the panel.
  function authorFacts(author, full = false) {
    const amount = (value) => typeof value === 'number' ? (full ? fullNumber : compactNumber).format(value) : value;
    const date = author.joined && new Date(author.joined * 1000);
    const when = date && (full ? new Intl.DateTimeFormat(uiLanguage(), { year: 'numeric', month: 'long' }).format(date) : String(date.getFullYear()));
    return [
      author.followers != null && { text: tr('{value} 粉丝', { value: amount(author.followers) }), strong: true },
      author.following != null && { text: tr('{value} 关注', { value: amount(author.following) }) },
      when && { text: tr('{value} 加入', { value: when }), icon: 'calendar' },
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
  // What an author usually gets, from the works of theirs seen on this page or on their own page.
  function analyseAuthor(author, workId) {
    const key = [...authors].find(([, info]) => info === author)?.[0];
    const works = [...authorOfWork].filter(([, owner]) => owner === key).map(([id]) => {
      const stats = workStatsById.get(id) || {};
      const plays = metaPlayCounts.get(metaPlayAliases.get(id) || id)?.count ?? stats.plays;
      const unix = idCache.get(id)?.unix ?? (metaPlatform === 'instagram' ? FBIGParser.extractInstagramIdUnix(id) : metaPlatform === 'x' ? FBIGParser.extractTwitterSnowflakeUnix(id) :
        ['tiktok', 'douyin'].includes(metaPlatform) ? FBIGParser.extractTikTokSnowflakeUnix(id) : null);
      return { id, plays, likes: stats.likes, comments: stats.comments, unix };
    }).filter((work) => !String(work.id).startsWith('author-') && typeof work.plays === 'number' && work.plays > 0);
    works.sort((a, b) => (b.unix || 0) - (a.unix || 0));
    const others = works.filter((work) => work.id !== workId).slice(0, 30);
    if (others.length < 3) return null;
    const middle = (values) => { const sorted = [...values].sort((a, b) => a - b); const half = sorted.length >> 1; return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2; };
    const typical = middle(others.map((work) => work.plays));
    const rated = works.filter((work) => typeof work.likes === 'number');
    const times = works.map((work) => work.unix).filter(Boolean).sort((a, b) => b - a);
    const gaps = times.slice(1).map((time, index) => (times[index] - time) / 86400);
    const current = works.find((work) => work.id === workId);
    return {
      count: others.length, typical, best: others.reduce((top, work) => work.plays > top.plays ? work : top),
      engagement: rated.length >= 3 ? rated.reduce((sum, work) => sum + work.likes + (typeof work.comments === 'number' ? work.comments : 0), 0) / rated.reduce((sum, work) => sum + work.plays, 0) : null,
      reach: typeof author.followers === 'number' && author.followers > 0 ? typical / author.followers : null,
      days: gaps.length >= 3 ? middle(gaps) : null,
      times: current ? current.plays / typical : null
    };
  }
  // A small tick in the first pill of a cover: this work has been downloaded.
  function markSaved(pill) {
    const tick = drawPanelIcon('tick', 13);
    tick.classList.add('saved');
    // No role="img": the label is placed by the first picture found in the cover, and that must not be this one.
    pill.append(tick);
  }
  const percent = (value) => `${(value * 100).toFixed(value < 0.1 ? 1 : 0)}%`;
  function paceText(days) {
    if (days == null) return null;
    const value = days < 1 ? '<1' : days.toFixed(days < 10 ? 1 : 0).replace(/\.0$/, '');
    return tr('{value} 天一条', { value: value });
  }
  function timesLabel(times) {
    const node = document.createElement('span');
    node.className = `times ${times >= 1.5 ? 'is-high' : times <= 0.5 ? 'is-low' : ''}`;
    const value = times >= 10 ? fullNumber.format(Math.round(times)) : times.toFixed(1);
    node.textContent = tr('平时的 {value} 倍', { value: value });
    return node;
  }
  function analysisGrid(found) {
    const grid = document.createElement('dl');
    grid.className = 'analysis';
    const cell = (label, value) => {
      if (value == null) return;
      const box = document.createElement('div');
      const name = document.createElement('dt');
      const figure = document.createElement('dd');
      name.textContent = label;
      figure.append(value);
      box.append(name, figure);
      grid.append(box);
    };
    cell(tr('平时播放'), compactNumber.format(found.typical));
    cell(tr('最高播放'), compactNumber.format(found.best.plays));
    cell(tr('互动率'), found.engagement == null ? null : percent(found.engagement));
    cell(tr('播放占粉丝'), found.reach == null ? null : percent(found.reach));
    cell(tr('更新频率'), paceText(found.days));
    const note = document.createElement('small');
    note.textContent = tr('按最近 {n} 条作品计算', { n: found.count });
    grid.append(note);
    return grid;
  }

  // Row under a feed post's date: short facts, with the exact numbers and the bio behind "more".
  function postAuthor(key, author, refresh, workId) {
    const found = analyseAuthor(author, workId);
    const box = document.createElement('div');
    box.className = 'post-author';
    const open = openAuthors.has(key);
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? tr('收起§作者资料') : tr('展开§作者资料');
    toggle.append(drawPanelIcon(open ? 'expand' : 'fold', 12));
    toggle.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (open) openAuthors.delete(key); else openAuthors.add(key);
      refresh();
    });
    const line = authorLine(author, false);
    const fact = (label, value) => {
      if (value == null) return;
      const node = document.createElement('span');
      const figure = document.createElement('b');
      figure.textContent = value;
      node.append(`${label} `, figure);
      line.append(node);
    };
    if (found) {
      fact(tr('平时播放'), compactNumber.format(found.typical));
      fact(tr('互动率'), found.engagement == null ? null : percent(found.engagement));
      fact(tr('更新频率'), paceText(found.days));
    }
    if (!open) box.append(line);
    // Last row: link, the start of the introduction, and the button that opens the rest.
    const more = document.createElement('span');
    more.className = 'more';
    const site = line.querySelector('a');
    if (site && !open) more.append(site);
    if (author.bio && !openAuthors.has(key)) {
      const intro = document.createElement('span');
      intro.className = 'intro';
      intro.textContent = author.bio.replace(/\s+/g, ' ');
      intro.title = author.bio;
      more.append(intro);
    }
    if (author.bio || author.joined || found) more.append(toggle);
    if (more.childElementCount) box.append(more);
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
      if (found) card.append(analysisGrid(found));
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

  // A label needs a positioned box. Making one out of a plain wrapper is only safe while the cover does not hang
  // on a box further out: such a cover would shrink to nothing. The label then hangs on that same outer box.
  function canAnchor(card, cover) {
    if (getComputedStyle(card).position !== 'static') return false;
    for (let node = cover; node && node !== card; node = node.parentElement) {
      const { position } = getComputedStyle(node);
      if (position === 'relative' || position === 'sticky') return true;
      if (position === 'absolute' || position === 'fixed') return card.contains(node.offsetParent) && node.offsetParent !== card;
    }
    return true;
  }

  function alignLabel(badge, cover) {
    badge.style.translate = '';
    const at = badge.getBoundingClientRect();
    const box = cover?.getBoundingClientRect();
    if (!box?.width || !at.width) return;
    const x = box.left + 6 - at.left;
    const y = box.top + 6 - at.top;
    if (Math.abs(x) > 8 || Math.abs(y) > 8) badge.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
  }

  function schedulePlatformCards() {
    if (!PLATFORM_CARDS || platformCardFrame !== null) return;
    platformCardFrame = setTimeout(() => {
      platformCardFrame = null;
      if (!chrome.runtime?.id) return;
      const cards = new Map();
      const hrefs = new Map();
      const covers = new Map();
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
        if (![...cards].some(([other, known]) => known === id && other.parentElement === card.parentElement)) {
          cards.set(card, id);
          covers.set(card, cover);
        }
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
        const saved = doneWorks.has(`${metaPlatform}/${id}`);
        const shown = JSON.stringify([saved, date.dateTimeStr, views, rate, author, openAuthors.has(authorKey), author && analyseAuthor(author, id)]);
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
        const when = withoutThisYear(date.dateTimeStr.slice(0, 16));
        const rows = [item('', inPost ? tr('发布于 {value}', { value: when }) : when, inPost && 'calendar')];
        if (views != null) {
          const value = typeof views === 'number' ? fullNumber.format(views) : views;
          rows.push(item('', tr('浏览量 {value}', { value: value }), 'view'));
        }
        if (rate) {
          const pace = item('traceflow-rate', rate);
          pace.title = tr('平均每小时播放：播放量除以发布至今的小时数');
          rows.push(pace);
        }
        badge.classList.toggle('on-dark', inPost && isDarkPage());
        const times = author ? analyseAuthor(author, id)?.times : null;
        if (times != null) rows.push(timesLabel(times));
        if (author) rows.push(postAuthor(authorKey, author, schedulePlatformCards, id));
        if (saved) markSaved(rows[0]);
        badge.replaceChildren(...rows);
        badge.dataset.shown = shown;
        badge.title = [saved && tr('已下载'), date.dateTimeStr].filter(Boolean).join(' · ');
        badge.dataset.work = id;
        if (!inPost && canAnchor(card, covers.get(card))) card.setAttribute('data-traceflow-meta-anchor', '');
        if (inPost) {
          // Under the author's name: the header row is the outermost block that still excludes the action bar.
          let header = card.querySelector('[data-testid="User-Name"]');
          while (header && header.parentElement !== card && !header.parentElement.querySelector('[role="group"]')) header = header.parentElement;
          if (header && header.parentElement !== card) {
            if (header.nextElementSibling !== badge) header.after(badge);
          } else if (badge.parentElement !== card) card.prepend(badge);
        } else {
          if (badge.parentElement !== card) card.prepend(badge);
          alignLabel(badge, covers.get(card));
        }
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

  // An opened Instagram work is described by the panel alone: no second label in the post and no buttons on the video.
  // They come back when the visitor has closed the panel for this work, or when it has nothing to show.
  const openedWork = () => metaPlatform === 'instagram' && /^\/(?:[\w.]+\/)?(?:p|reel|tv)\/([\w-]{5,})\/?$/.exec(location.pathname)?.[1] || '';
  // In a feed it is closed for the work it showed, not for the address of the page.
  const panelDismissed = () => dismissedForUrl !== null && [location.href, lastResult?.url].some((url) => url && dismissedForUrl === FBIGParser.canonicalizePostUrl(url));
  let opened = { id: '', at: 0 };
  const panelCoversOpened = () => {
    const id = openedWork();
    if (id !== opened.id) {
      opened = { id, at: Date.now() };
      if (id) setTimeout(scheduleMetaCards, 2100);
    }
    // The panel needs a moment to appear; the buttons must not flash up meanwhile. A panel that has the play
    // count only cannot download yet, so it does not replace them.
    return Boolean(id && chrome.runtime?.id && !panelDismissed() && (document.getElementById(BADGE_ID)?.dataset.work === id || Date.now() - opened.at < 2000));
  };
  // Asked by extension/content.js (same isolated world) before it puts its buttons on a video or in the site's own bar.
  // The panel has all of them, on every site and page. They come back when the visitor closed the panel or it is not
  // there; not in the moment before it appears, or they would flash up. On the timelines of Facebook's pages and groups
  // the panel does not follow the posts, so the buttons stay the way to download from there.
  const ownTimeline = () => metaPlatform === 'facebook' && !FBIGParser.extractTargetId(location.href) && !/^\/(?:home\.php|watch\/?)?$/.test(location.pathname);
  let coveredAt = Date.now();
  let coverTimer = null;
  globalThis.traceflowPanelCovers = () => {
    if (!chrome.runtime?.id || panelDismissed()) return false;
    const host = document.getElementById(BADGE_ID);
    if (panelCoversOpened() || host && (host.dataset.current || !ownTimeline())) { coveredAt = Date.now(); return true; }
    const left = coveredAt + 2500 - Date.now();
    if (left <= 0) return false;
    if (!coverTimer) coverTimer = setTimeout(() => { coverTimer = null; globalThis.traceflowPanelMoved?.(); }, left + 50);
    return true;
  };

  // A post opened over the page is one wide box with the picture beside the text. The label belongs in the text
  // column under the author's name; at the top of the box it would lie on the dimmed page.
  function placeMetaBadge(card, badge) {
    const dialog = metaPlatform === 'instagram' && card.tagName !== 'A' && card.closest('[role="dialog"]');
    const picture = dialog && [...card.querySelectorAll('video, img')].find((node) => node.getBoundingClientRect().width >= 200);
    let header = null;
    if (picture) {
      for (const link of card.querySelectorAll('a[href^="/"]')) {
        if (link.contains(picture) || badge.contains(link) || !FBIGParser.profileKey(link.href)) continue;
        header = link;
        while (header.parentElement !== card && !header.parentElement.contains(picture) &&
          !header.parentElement.contains(badge) && header.parentElement.getBoundingClientRect().height < 120) header = header.parentElement;
        break;
      }
    }
    badge.classList.toggle('in-dialog', Boolean(dialog));
    if (header && header.parentElement !== card) {
      if (header.nextElementSibling !== badge) header.after(badge);
    } else if (badge.parentElement !== card) card.prepend(badge);
  }

  function scheduleMetaCards() {
    if (metaCardFrame !== null) return;
    metaCardFrame = requestAnimationFrame(() => {
      metaCardFrame = null;
      if (!chrome.runtime?.id || !supportsMetaPlayCounts) return;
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
        const article = link.closest('article, [role="article"], [aria-posinset]');
        // Photos in the Instagram feed are not linked; the link around the post's age names the post.
        const names = metaPlatform === 'instagram' && article && link.querySelector('time');
        const card = thumbnail ? link : names || article?.querySelector('video') ? article : null;
        if (metaPlatform === 'instagram' && card === article && article?.querySelector('video') && !instagramVideoAuthors.has(id)) instagramVideoAuthors.set(id, '');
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
            } else if (card.hasAttribute('data-traceflow-meta-anchor') || canAnchor(card, thumbnail)) {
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
        const article = card.tagName === 'A' && card.closest('article, [role="article"], [aria-posinset]');
        if (!article || !id) continue;
        const previews = posts.get(article) || new Map();
        if (previews.has(id)) cards.delete(card); else previews.set(id, card);
        posts.set(article, previews);
      }
      for (const [article, previews] of posts) {
        const named = metaPlatform === 'instagram' && FBIGParser.extractTargetId(article.querySelector('a[href] time')?.closest('a').href);
        const id = named || [...previews.keys()][0];
        if (!named && (previews.size > 1 || cards.has(article) && cards.get(article) !== id)) continue;
        for (const preview of previews.values()) cards.delete(preview);
        cards.set(article, id);
      }
      feedPosts = new Map([...cards].filter(([card, id]) => card.tagName !== 'A' && id));
      if (metaPlatform === 'instagram') {
        const wanted = new Set();
        // Opening a work changes the address while the grid stays behind it: it is still the same author's list.
        if (!document.querySelector('[role="dialog"] article')) {
          instagramGrid = /^\/([\w.]+)\/(?:reels\/)?$/.test(location.pathname) && FBIGParser.profileKey(location.href)?.split('/')[1] || '';
        }
        for (const [card, id] of cards) {
          if (!id) continue;
          const { top, bottom } = card.getBoundingClientRect();
          // Read a little ahead, so that the next posts are ready when they come into view.
          const ahead = card.tagName === 'A' ? 0 : 0.7;
          if (bottom < 0 || top > innerHeight * (1 + ahead)) continue;
          const distance = Math.max(0, top);
          const ask = (path) => { wanted.add(path); requestInstagramPage(path, distance); };
          if (card.tagName === 'A' && /\/p\//.test(card.pathname)) instagramPhotos.add(id);
          // The author's latest works come in one answer and often include this one, so signed in they go first.
          const posted = card.tagName !== 'A' ? instagramPostAuthor(card) : '';
          if (posted) {
            authorOfWork.set(id, posted);
            if (instagramVideoAuthors.get(id) === '') instagramVideoAuthors.set(id, posted);
            if (!(authors.has(posted) && instagramPages.get(`/${posted}/reels/`) === 'done')) ask(`/${posted}/reels/`);
          }
          const lister = posted || instagramGrid || FBIGParser.profileKey(location.href)?.split('/')[1];
          const listed = instagramViewer && lister && instagramPages.get(`/${lister}/reels/`) === 'waiting' && !instagramListed.has(lister);
          // Only the works and reels tabs list the author's own works; saved and tagged ones are other people's.
          const own = card.tagName === 'A' && lister && lister === instagramGrid;
          if (instagramLacks(id) && !listed) ask(own && instagramFeedFor(lister, id) || `/p/${id}/`);
          const author = instagramVideoAuthors.get(id);
          if (author && !metaPlayCounts.has(id) && instagramPages.get(`/p/${id}/`) === 'done') ask(`/${author}/reels/`);
        }
        dropInstagramRequests(wanted);
      }
      if (metaPlatform === 'facebook') {
        for (const article of document.querySelectorAll('[role="article"], [aria-posinset]')) {
          if (article.parentElement?.closest('[role="article"], [aria-posinset]')) continue;
          const { top, bottom } = article.getBoundingClientRect();
          if (bottom < 0 || top > innerHeight * 1.5) { if (!metaCardBadges.has(article)) continue; }
          const author = facebookPostAuthor(article);
          if (!author) continue;
          // A post whose own ID the page does not give still gets its author's row.
          const id = cards.get(article) || `author-${author}`;
          cards.set(article, id);
          authorOfWork.set(id, author);
          requestFacebookAuthor(author);
        }
        const profile = FBIGParser.profileKey(location.href)?.split('/')[1];
        if (profile) requestFacebookAuthor(profile);
        const here = FBIGParser.extractTargetId(location.href);
        const owner = here && (/^\/([\w.-]+)\/(?:videos|posts|photos)\//.exec(location.pathname)?.[1].toLowerCase() || facebookPlayerAuthor());
        if (owner) {
          authorOfWork.set(metaPlayAliases.get(here) || here, owner);
          requestFacebookAuthor(owner);
        }
      }
      const shown = panelCoversOpened() && openedWork();
      if (shown) for (const [card, id] of cards) if (id === shown && card.tagName !== 'A') cards.delete(card);
      for (const [card, badge] of metaCardBadges) {
        const id = cards.get(card);
        if (id && (formatMetaPlayCount(id) || cardDate(id) || card.tagName !== 'A' && authorFor(id))) continue;
        badge.remove();
        card.removeAttribute('data-traceflow-meta-anchor');
        metaCardBadges.delete(card);
      }
      for (const [card, id] of cards) {
        const label = formatMetaPlayCount(id);
        const published = id && cardDate(id);
        if (!id || (!label && !published && (card.tagName === 'A' || !authorFor(id)))) continue;
        let badge = metaCardBadges.get(card);
        if (!badge) {
          if (!metaCardStyle) {
            metaCardStyle = document.createElement('style');
            metaCardStyle.textContent = CARD_CSS;
            document.head.append(metaCardStyle);
          }
          badge = document.createElement('span');
          badge.className = 'traceflow-work-meta';
          metaCardBadges.set(card, badge);
        }
        placeMetaBadge(card, badge);
        const coverWidth = instagramCoverWidths.get(card);
        if (coverWidth) {
          card.removeAttribute('data-traceflow-meta-anchor');
          badge.style.setProperty('--traceflow-meta-width', coverWidth);
        } else {
          if (staticAnchors.has(card)) card.setAttribute('data-traceflow-meta-anchor', '');
          badge.style.removeProperty('--traceflow-meta-width');
        }
        // Photos have no play count. Say it is unavailable only for a video, and on Instagram only
        // after everything that could have it has been read.
        const source = instagramVideoAuthors.get(id);
        const later = !label && source !== undefined && !instagramBlocked && (instagramPaused() || instagramRetries.has(`/p/${id}/`)) && instagramPages.get(`/p/${id}/`) !== 'done';
        const missing = !label && !later && (metaPlatform === 'facebook' ? facebookVideos.has(id) : source !== undefined &&
          (instagramBlocked || instagramPages.get(`/p/${id}/`) === 'done' && (!source || instagramPages.get(`/${source}/reels/`) === 'done')));
        const inPost = card.tagName !== 'A';
        badge.classList.toggle('is-post', inPost);
        badge.classList.toggle('on-dark', inPost && isDarkPage());
        const rate = inPost && idCache.has(id) ? hourlyPlays(id, published.unix) : '';
        const author = inPost && authorFor(id);
        const authorKey = author && (author.handle || author.name);
        // A photo's cover has no plays to show, so it gets its likes and comments instead.
        const photo = !inPost && !label && instagramPhotos.has(id) && !instagramVideoAuthors.has(id) ? workStatsById.get(id) : null;
        const saved = doneWorks.has(`${metaPlatform}/${id}`);
        const fingerprint = JSON.stringify([saved, published?.dateTimeStr ?? null, published?.estimated && estimateNote(), label, photo?.likes, photo?.comments, missing, later, inPost, rate, author, openAuthors.has(authorKey), author && analyseAuthor(author, id)]);
        if (badge.dataset.metadata !== fingerprint) {
          const rows = [];
          if (published) {
            const time = document.createElement('time');
            const short = withoutThisYear(published.label);
            time.dateTime = published.iso;
            time.title = published.estimated ? `${published.dateTimeStr}\n${estimateNote()}` : published.dateTimeStr;
            time.textContent = inPost ? tr('发布于 {value}', { value: short }) : short;
            rows.push(time);
          }
          const plays = document.createElement('span');
          plays.textContent = label || (missing ? tr('播放量未提供') : later ? tr('播放量稍后重试') : '');
          const playsText = plays.textContent;
          if (!inPost && playsText) {
            const count = metaPlayCounts.get(metaPlayAliases.get(id) || id)?.count;
            plays.textContent = count == null ? '—' : typeof count === 'number' ? compactNumber.format(count) : count;
          }
          if (playsText) rows.push(plays);
          const draw = (row, name) => row?.prepend(drawPanelIcon(name, inPost ? 15 : 13));
          if (!inPost) {
            draw(rows.find(row => row.tagName === 'TIME'), 'calendar');
            draw(rows.find(row => row === plays), 'play');
          }
          const reactions = [];
          for (const [value, icon, text] of [[photo?.likes, 'heart', (amount) => tr('点赞 {value}', { value: amount })], [photo?.comments, 'comment', (amount) => tr('评论 {value}', { value: amount })]]) {
            if (value == null) continue;
            const node = document.createElement('span');
            node.textContent = typeof value === 'number' ? compactNumber.format(value) : value;
            const amount = typeof value === 'number' ? fullNumber.format(value) : value;
            reactions.push(text(amount));
            draw(node, icon);
            rows.push(node);
          }
          if (inPost) {
            draw(rows.find(row => row.tagName === 'TIME'), 'calendar');
            draw(rows.find(row => row === plays), 'play');
            if (rate) {
              const pace = document.createElement('span');
              pace.className = 'traceflow-rate';
              pace.textContent = rate;
              pace.title = tr('平均每小时播放：播放量除以发布至今的小时数');
              rows.push(pace);
            }
            const times = author ? analyseAuthor(author, id)?.times : null;
            if (times != null) rows.push(timesLabel(times));
            if (author) rows.push(postAuthor(authorKey, author, scheduleMetaCards, id));
          }
          if (saved && rows[0]) markSaved(rows[0]);
          badge.replaceChildren(...rows);
          if (!inPost) alignLabel(badge, card.querySelector('img, video, [role="img"], [style*="background-image"]'));
          badge.dataset.metadata = fingerprint;
          badge.title = [saved && tr('已下载'), published?.dateTimeStr, playsText, ...reactions].filter(Boolean).join(' · ');
        }
      }
    });
  }

  if (supportsMetaPlayCounts) {
    {
      window.addEventListener('resize', scheduleMetaCards, { passive: true });
      // Also while scrolling goes on, not only after it stops.
      let settled = null;
      window.addEventListener('scroll', () => { settled ??= setTimeout(() => { settled = null; scheduleMetaCards(); }, 200); }, { passive: true });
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

  // Instagram sends the addresses of a feed's videos and pictures along with the posts, so downloading them needs
  // no further question to Instagram and keeps working while it limits reading.
  async function feedMedia(id) {
    if (!mediaCache.has(id)) scanInitialScripts();
    if (mediaCache.has(id)) return mediaCache.get(id);
    if (metaPlatform === 'facebook') {
      if (/^\d+$/.test(id) && !facebookWatchMedia.has(id)) await lookupFacebookWatch(`https://www.facebook.com/reel/${id}`, id);
      return facebookWatchMedia.get(id) || null;
    }
    if (instagramViewer && !instagramPaused()) await readInstagramWork(id);
    return mediaCache.get(id) || null;
  }
  // For the download button next to a post (extension/content.js, same isolated world).
  if (supportsMetaPlayCounts) globalThis.traceflowPageMedia = (id) => mediaCache.get(String(id)) || null;

  // The article that is this very work, not one that only links to it or quotes it. The link around a post's time
  // names it; without one, a single article on the page is taken unless its links name another work.
  function articleOf(id) {
    const own = (el, selector) => Array.from(el.querySelectorAll(selector)).filter((node) => node.closest('article') === el);
    const articles = Array.from(document.querySelectorAll('article'));
    const named = (el) => own(el, 'a[href] time').map((time) => FBIGParser.extractTargetId(time.closest('a').href)).find(Boolean);
    const exact = articles.find((el) => named(el) === String(id));
    if (exact) return exact;
    const links = (el) => new Set(own(el, 'a[href]').map((a) => FBIGParser.extractTargetId(a.href)).filter(Boolean));
    return articles.find((el) => !named(el) && links(el).size === 1 && links(el).has(String(id))) ||
      (articles.length === 1 && !named(articles[0]) && !links(articles[0]).size ? articles[0] : null);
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
    const pageHref = location.href;
    let limited = false;

    // A post inside a feed: only its own data will do, the rest of the page is about other posts.
    if (supportsMetaPlayCounts && targetId && targetId !== FBIGParser.extractTargetId(location.href)) return feedMedia(targetId);

    if (platform === 'facebook' && /^\d+$/.test(targetId) && /^\/reels?\//.test(new URL(url).pathname)) {
      if (!facebookWatchMedia.has(targetId)) await lookupFacebookWatch(url, targetId);
      if (facebookWatchMedia.has(targetId)) return facebookWatchMedia.get(targetId);
      limited = readingPaused(platform);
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
      limited = readingPaused(platform);
      if (!limited) try {
        const synResp = await fetch(
          `https://cdn.syndication.twimg.com/tweet-result?id=${encodeURIComponent(targetId)}&token=x`,
          { credentials: 'omit' }
        );
        limited = synResp.status === 429;
        if (limited) pauseReading(platform);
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
      if (location.href !== pageHref) return null;
      // Replies on the same page have their own photos; read only this post.
      const article = articleOf(targetId);
      const xPhotos = Array.from(article?.querySelectorAll('img[src*="pbs.twimg.com/media/"]') || [])
        .filter((img) => img.closest('article') === article)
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
      if (xPhotos.length > 0 && !Array.from(article.querySelectorAll('video')).some((video) => video.closest('article') === article)) {
        return { mediaType: 'images', imageUrls: xPhotos, videoUrl: null };
      }
    }

    // Another work may have been opened while the requests above were under way; the page now shows that one.
    if (location.href !== pageHref) return null;
    // With several posts on the page, only the one asked for; null when it cannot be told apart.
    let post = document;
    if (targetId && (platform === 'instagram' || platform === 'x')) {
      if (document.querySelector('article')) post = articleOf(targetId);
    }
    // A post quoted inside this one is an article of its own.
    const inPost = (selector) => Array.from(post?.querySelectorAll(selector) || []).filter((el) => post === document || el.closest('article') === post);

    // DOM fallback: check Instagram photo/carousel post if no video element inside article
    if (platform === 'instagram' && post && post !== document && !inPost('video').length) {
      const igImgs = inPost('img[srcset], img[src^="https://"]')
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
    const videoEl = findMostVisibleElement(inPost('video'));
    const domSrc = videoEl?.currentSrc || videoEl?.src || '';
    if (/^https?:\/\//i.test(domSrc)) {
      return { mediaType: 'video', videoUrl: domSrc, imageUrls: null };
    }
    const sourceEl = videoEl?.querySelector?.('source[src^="http"]');
    if (sourceEl?.src) {
      return { mediaType: 'video', videoUrl: sourceEl.src, imageUrls: null };
    }

    if (limited || readingPaused(platform)) return { limited: true };
    try {
      const resp = await fetch(url, { credentials: 'include', headers: { Accept: 'text/html' } });
      if (resp.status === 429) {
        pauseReading(platform);
        return { limited: true };
      }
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

    if (!targetId) {
      const metaCtx = detectActiveMetaContext();
      if (metaCtx) {
        targetId = metaCtx.id;
        url = metaCtx.url;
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
  // A platform that answered HTTP 429 is not asked for pages again until then; what the page already holds stays usable.
  const limitedUntil = { facebook: 0, x: 0, tiktok: 0 };
  const readingPaused = (platform) => platform === 'instagram' ? instagramPaused() : Date.now() < limitedUntil[platform];
  function pauseReading(platform) {
    if (platform === 'instagram') pauseInstagram();
    else if (platform in limitedUntil) limitedUntil[platform] = Date.now() + 300000;
  }

  function lookupFacebookWatch(url, id) {
    if (facebookWatchRequests.has(id)) return facebookWatchRequests.get(id);
    if (readingPaused('facebook')) return Promise.resolve(null);
    const request = (async () => {
      const watchUrl = new URL('/watch/', url);
      watchUrl.searchParams.set('v', id);
      const response = await fetch(watchUrl, {
        credentials: 'omit',
        headers: { Accept: 'text/html,application/xhtml+xml' },
        signal: AbortSignal.timeout(10000)
      });
      if (response.status === 429) pauseReading('facebook');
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
    const platform = FBIGParser.detectPlatform(url);
    // While the platform limits reading, nothing is asked for; a scan after the pause comes back here.
    if (fetchedFallbackUrls.has(url) || readingPaused(platform)) return;
    fetchedFallbackUrls.add(url);
    try {
      const targetId = FBIGParser.extractTargetId(url);
      const facebookReel = platform === 'facebook' && /^\d+$/.test(targetId) && /^\/reels?\//.test(new URL(url).pathname);
      let parsed = facebookReel ? await lookupFacebookWatch(url, targetId) : null;
      if (!parsed && readingPaused(platform)) {
        fetchedFallbackUrls.delete(url);
        return;
      }
      if (!parsed) {
        // Instagram leaves the work data out unless an HTML page is asked for.
        const resp = await fetch(url, { credentials: 'include', headers: { Accept: 'text/html' } }).catch(() => null);
        if (resp?.status === 429) {
          pauseReading(platform);
          if (readingPaused(platform)) fetchedFallbackUrls.delete(url);
          return;
        }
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
        if (response.status === 429) return 'limited';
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
    if (FBIGParser.usesLocalMedia(result?.platform)) return tr('下载作品');
    const tid = result?.targetId || FBIGParser.extractTargetId(result?.url || location.href);
    const cached = tid ? mediaCache.get(String(tid)) : null;
    if (cached?.mediaType === 'images' && cached.imageUrls?.length) {
      return tr('下载 {n} 张', { n: cached.imageUrls.length });
    }
    if ((result?.url || location.href).includes('/photo/')) {
      return tr('下载图文');
    }
    return tr('下载原片');
  }

  // The panel is redrawn as a whole; a picture that is made anew each time would blink.
  const panelPictures = new Map();
  function panelPicture(src, className) {
    let photo = panelPictures.get(className);
    if (photo?.dataset.src !== src) {
      photo = document.createElement('img');
      photo.className = className;
      photo.alt = '';
      photo.referrerPolicy = 'no-referrer';
      photo.dataset.src = src;
      const made = photo;
      photo.addEventListener('error', () => made.remove());
      photo.src = src;
      panelPictures.set(className, photo);
    }
    return photo.complete && !photo.naturalWidth ? '' : photo;
  }
  // After the extension is updated or switched off, a page that stays open keeps a panel that no longer works.
  function showStalePanel() {
    const root = document.getElementById(BADGE_ID)?.shadowRoot?.querySelector('.panel');
    if (!root) return;
    root.classList.add('collapsed');
    const again = document.createElement('button');
    again.type = 'button';
    again.className = 'mini';
    again.dataset.action = 'reload';
    again.textContent = tr('溯光已更新，点这里刷新页面');
    again.addEventListener('click', () => location.reload());
    root.replaceChildren(again);
  }
  function removeBadge() {
    const existing = document.getElementById(BADGE_ID);
    if (!existing) return;
    existing.remove();
    globalThis.traceflowPanelMoved?.();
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
    // The work's own page and caption go with the file: they name it in the lists and in the library.
    const about = { page: FBIGParser.savedUrl(result.url || location.href), title: captionOf(result) };
    let part = {}; // which file of how many
    // A page blob belongs to this page's own click; everything else can be followed when the background was stopped.
    const sendDownload = message => {
      const whole = {...about, ...part, ...message, progressId};
      return message.type === 'DOWNLOAD_PAGE_BLOB' ? chrome.runtime.sendMessage(whole) : traceflowDownloads.ask(whole);
    };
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
      return {ok:outcome?.ok,label:onProgress ? outcome?.label || '失败' : outcome?.error || getDownloadButtonLabel(result),error:outcome?.error};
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
        part = { part: i, of: total };
        const idxStr = String(i + 1).padStart(2, '0');
        // Let the browser stream X videos instead of holding each whole file in the page.
        let rawBlob = result.platform === 'x' && FBIGParser.imageUrlExtension(imgUrl) === 'mp4' ? null : await fetchMediaBlob(imgUrl);
        if (rawBlob === 'limited') return { ok: false, label: okCount ? `平台限制读取，已保存 ${okCount} 张` : '平台限制读取，稍后再试' };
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
          else if (onProgress) return {ok:false, label:resp?.label || '失败', error:resp?.error};
        }
        onProgress?.(okCount === total ? 100 : Math.min(99, Math.round(okCount / total * 100)));
        if (i + 1 < total) await sleep(220);
      }
      return { ok: okCount > 0, label: okCount > 0 ? `已保存 ${okCount} 张` : '失败' };
    }

    const videoUrl = media?.videoUrl;
    if (!videoUrl) {
      return { ok: false, label: media?.limited ? '平台限制读取，稍后再试' : '未找到源' };
    }

    const filename = `${plat}-${result.ymd}-${targetId}.mp4`;

    const resp = await sendDownload({
      type: 'DOWNLOAD_VIDEO',
      url: videoUrl,
      filename
    });
    if (resp?.unreachable) {
      // The background does not answer at all: the page saves the file itself.
      const blob = await fetchMediaBlob(videoUrl);
      if (blob && blob !== 'limited' && FBIGParser.mediaFileExtension(new Uint8Array(await blob.slice(0, 64).arrayBuffer())) === 'mp4') {
        triggerBlobDownload(blob, filename);
        return { ok: true, label: '已保存' };
      }
    }
    return { ok: Boolean(resp?.ok), label: resp?.label || (resp?.ok ? '已开始' : '失败'), error: resp?.error };
  }

  // The account signed in on this page, read from what the page itself holds. Shown in the panel only:
  // never stored, sent or attached to collected works.
  let pageAccount = null;
  let accountTries = 0;
  if (metaPlatform === 'xiaohongshu') chrome.storage?.local?.get(XIAOHONGSHU_ME_KEY).then((data) => {
    xiaohongshuMe = data?.[XIAOHONGSHU_ME_KEY] || null;
    if (xiaohongshuMe && (!pageAccount || pageAccount.key === xiaohongshuMe.id)) authors.set(xiaohongshuMe.id, { ...xiaohongshuMe.info, ...authors.get(xiaohongshuMe.id) });
    scheduleScan(150);
  }).catch(() => {});
  // Without the page's data: the link to one's own profile in the site's navigation.
  function accountFromPage(platform) {
    if (platform === 'xiaohongshu') {
      for (const photo of document.querySelectorAll('a[href*="/user/profile/"] img')) {
        const link = photo.closest('a');
        const id = /\/user\/profile\/([\da-f]{24})/i.exec(link.getAttribute('href'))?.[1];
        if (id && /^(?:我|Me)$/.test(link.textContent.trim())) return { name: xiaohongshuMe?.id === id ? xiaohongshuMe.info.name : '我', key: id, avatar: /^https:\/\//.test(photo.src) ? photo.src : '' };
      }
      return null;
    }
    const links = { instagram: 'a[href^="/"] img', tiktok: 'a[data-e2e="nav-profile"] img, [data-e2e="profile-icon"] img' }[platform];
    if (!links) return null;
    for (const photo of document.querySelectorAll(links)) {
      const link = photo.closest('a');
      const name = /^\/@?([\w.]{2,30})\/?$/.exec(link?.getAttribute('href') || '')?.[1];
      if (!name || !FBIGParser.profileKey(link.href) || platform === 'instagram' && (link.closest('article, main') || link.getBoundingClientRect().right > 400)) continue;
      return { name, key: name.toLowerCase(), avatar: /^https:\/\//.test(photo.src) ? photo.src : '' };
    }
    return null;
  }
  function readAccount(platform) {
    if (pageAccount) return pageAccount;
    if (accountTries >= 12) return pageAccount = accountFromPage(platform);
    accountTries++;
    const account = (name, avatar, key) => typeof name === 'string' && name.trim()
      ? { name: name.trim().slice(0, 60), key: typeof key === 'string' ? key : '', avatar: /^https:\/\//.test(avatar || '') ? avatar : '' } : null;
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
        const handle = button && [...button.querySelectorAll('span')].map(span => span.textContent.trim()).find(text => /^@\w{1,15}$/.test(text))?.slice(1).toLowerCase();
        if (handle && !authors.has(handle)) {
          const own = search('script:not([src])', '__INITIAL_STATE__', node => node.screen_name?.toLowerCase?.() === handle && Number.isSafeInteger(node.followers_count) ? node : null);
          if (own) authors.set(handle, { name, handle: '@' + own.screen_name, followers: own.followers_count, following: own.friends_count, ...(own.description ? { bio: own.description } : {}) });
        }
        return account(name, button?.querySelector('img')?.src, handle);
      },
      instagram: () => search('script[type="application/json"]', 'PolarisViewer', node => Array.isArray(node) && node[0] === 'PolarisViewer' && node[2]?.data?.username
        ? account(node[2].data.username, node[2].data.profile_pic_url, node[2].data.username.toLowerCase()) : null),
      facebook: () => search('script[type="application/json"]', 'CurrentUserInitialData', node => Array.isArray(node) && node[0] === 'CurrentUserInitialData' && Number(node[2]?.USER_ID) > 0
        ? account(node[2].NAME, document.querySelector('[role="banner"] svg image, [role="navigation"] svg image')?.getAttribute('xlink:href')) : null),
      tiktok: () => search('#__UNIVERSAL_DATA_FOR_REHYDRATION__', 'uniqueId', node => {
        const user = node['webapp.app-context']?.user;
        return user?.uniqueId ? account(user.nickName || user.uniqueId, [user.avatarUri].flat()[0], user.uniqueId.toLowerCase()) : null;
      }),
      douyin: () => search('#RENDER_DATA', 'nickname', node => {
        const user = node.user?.isLogin && (node.user.info || node.user);
        const key = user && (user.secUid || user.sec_uid);
        if (key && !authors.has(key) && user.followerCount > 0) authors.set(key, { name: user.nickname, followers: user.followerCount, ...(user.followingCount > 0 ? { following: user.followingCount } : {}) });
        return user ? account(user.nickname, user.avatarUrl || user.avatarThumb, key) : null;
      }),
      xiaohongshu: () => search('script:not([src])', '__INITIAL_STATE__', node => {
        const user = node.user?.userInfo?._rawValue || node.user?.userInfo;
        return user?.nickname && !user.guest ? account(user.nickname, user.images || user.imageb) : null;
      })
    };
    try { pageAccount = readers[platform]?.() || accountFromPage(platform); } catch { /* The header falls back to the product name. */ }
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
    host.style.bottom = `${keep(panelPlace?.bottom ?? ({ instagram: 100, x: 80 }[metaPlatform] || 20), height, innerHeight)}px`;
    globalThis.traceflowPanelMoved?.(); // progress cards of extension/content.js keep clear of the panel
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
        if (lastResult || document.getElementById(BADGE_ID)) renderBadge(lastResult);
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
  // What was collected and downloaded, kept up to date by the storage events; the panel draws from here.
  const DOWNLOADS_KEY = 'traceflow_downloads';
  let panelLists = { collected: [], downloads: [] };
  let downloadRecords = [];
  const takeCollected = (list) => { panelLists = { ...panelLists, collected: (list || []).slice(0, 6) }; };
  function takeDownloads(records) {
    downloadRecords = Object.values(records || {}).sort((a, b) => b.at - a.at);
    panelLists = { ...panelLists, downloads: downloadRecords.slice(0, 6) };
    countDone();
    // Draw once more when the oldest record that still counts as running stops doing so.
    clearTimeout(staleTimer);
    const ends = downloadRecords.filter((record) => !record.state && isRunning(record)).map((record) => record.at + 600000 - Date.now());
    if (ends.length) staleTimer = setTimeout(() => { takeDownloads(downloadRecords); drawn(); }, Math.min(...ends) + 50);
  }
  const drawn = () => { if (document.getElementById(BADGE_ID)) renderBadge(lastResult); };
  {
    // An event that comes before the first answer is newer than that answer.
    const heard = new Set();
    chrome.storage?.onChanged?.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes[COLLECTED_KEY]) { heard.add(COLLECTED_KEY); takeCollected(changes[COLLECTED_KEY].newValue); }
      if (!changes[DOWNLOADS_KEY]) return;
      heard.add(DOWNLOADS_KEY);
      takeDownloads(changes[DOWNLOADS_KEY].newValue);
      drawn();
    });
    chrome.storage?.local?.get([COLLECTED_KEY, DOWNLOADS_KEY]).then((data) => {
      if (!heard.has(COLLECTED_KEY)) takeCollected(data[COLLECTED_KEY]);
      if (!heard.has(DOWNLOADS_KEY)) takeDownloads(data[DOWNLOADS_KEY]);
      drawn();
    }, () => {});
  }

  const { workName, recordWork: nameOfRecord, isRunning, isUnknown, doneWorks: worksDone } = FBIGParser;
  const nameOfResult = (result) => result ? workName(result.url || location.href, String(result.targetId || '')) : '';
  function captionOf(result) {
    const id = String(result?.targetId || FBIGParser.extractTargetId(result?.url || location.href) || '');
    return workStatsById.get(id)?.title || '';
  }
  const savedHere = new Map(); // work -> when this page saved it; the browser may still be checking the file then
  let staleTimer = null;
  let doneWorks = new Set(); // for the marks on covers: one lookup per cover, however many records there are
  function countDone() {
    const works = worksDone(downloadRecords);
    for (const name of savedHere.keys()) works.add(name);
    const changed = works.size !== doneWorks.size || [...works].some((name) => !doneWorks.has(name));
    doneWorks = works;
    if (!changed) return;
    if (supportsMetaPlayCounts) scheduleMetaCards();
    if (PLATFORM_CARDS) schedulePlatformCards();
  }
  // 'running', 'done' or '' for the work that is open.
  function downloadState(name) {
    if (!name) return '';
    if (downloadRecords.some((record) => isRunning(record) && record.at > (savedHere.get(name) || 0) && nameOfRecord(record) === name)) return 'running';
    return doneWorks.has(name) ? 'done' : '';
  }
  let askedAgain = ''; // the work whose button asks "download again?"
  let askTimer = null;
  function askAgain(name) {
    clearTimeout(askTimer);
    askedAgain = name;
    if (name) askTimer = setTimeout(() => { askedAgain = ''; drawn(); }, 5000);
  }
  let problem = { name: '', text: '' }; // why the last download of a work failed
  const busyCovers = new Set(); // works whose cover is being saved, also across redraws
  let openCopyMenu = null; // { name: the work it is about, close, late: a redraw is waiting for it }

  const PANEL_COLLAPSED_KEY = 'page_panel_collapsed';
  let panelCollapsed = false;
  const PANEL_EVERYWHERE_KEY = 'page_panel_everywhere';
  let panelEverywhere = true;
  chrome.storage?.local?.get([PANEL_COLLAPSED_KEY, PANEL_PLACE_KEY, PANEL_EVERYWHERE_KEY]).then((data) => {
    panelEverywhere = data?.[PANEL_EVERYWHERE_KEY] !== false;
    panelCollapsed = data?.[PANEL_COLLAPSED_KEY] === true;
    const place = data?.[PANEL_PLACE_KEY];
    if (Number.isFinite(place?.right) && Number.isFinite(place?.bottom)) panelPlace = place;
    placePanel();
    if ((panelCollapsed || !panelEverywhere) && document.getElementById(BADGE_ID)) renderBadge(lastResult);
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
    heart: ["M12 20.5C12 20.5 3 15.4 3 9.1C3 6.3 5.2 4 7.9 4C9.6 4 11.1 4.9 12 6.3C12.9 4.9 14.4 4 16.1 4C18.8 4 21 6.3 21 9.1C21 15.4 12 20.5 12 20.5Z"],
    comment: ["M12 3.5C16.9 3.5 21 7.2 21 11.8C21 16.4 16.9 20 12 20C10.8 20 9.6 19.8 8.5 19.4L4 20.5L5 16.7C3.7 15.3 3 13.6 3 11.8C3 7.2 7.1 3.5 12 3.5Z"],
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
    table: ["M3 6.5C3 5.1 4.1 4 5.5 4H18.5C19.9 4 21 5.1 21 6.5V17.5C21 18.9 19.9 20 18.5 20H5.5C4.1 20 3 18.9 3 17.5Z", "M3 9.5H21M3 14.75H21M9.5 9.5V20"],
    picture: ["M3 6.5C3 5.1 4.1 4 5.5 4H18.5C19.9 4 21 5.1 21 6.5V17.5C21 18.9 19.9 20 18.5 20H5.5C4.1 20 3 18.9 3 17.5Z", "M3.5 16.5L8 12L15 19.5M13.5 15.5L16 13L20.5 17.5", "M15.5 8.5H15.51"],
    folder: ["M3 18V6.5C3 5.1 4.1 4 5.5 4H8.6C9.4 4 10.1 4.4 10.6 5L12 7H18.5C19.9 7 21 8.1 21 9.5V18C21 19.1 20.1 20 19 20H5C3.9 20 3 19.1 3 18Z"],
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
  const PLATFORM_NAMES = { douyin: '抖音', kuaishou: '快手', xiaohongshu: '小红书', tiktok: 'TikTok', instagram: 'Instagram', facebook: 'Facebook', x: 'X' };
  const MAX_COLLECTED = 500; // as in tracecut/background/service-worker.js
  // Records made before captions were kept hold the page's title, which may be nothing but the site's name.
  function collectedName(item) {
    const title = FBIGParser.meaningfulTitle(item.title);
    if (title) return title;
    const id = FBIGParser.extractTargetId(item.url);
    return [tr(PLATFORM_NAMES[item.platform] || ''), id || String(item.url).replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '')].filter(Boolean).join(' ');
  }
  const PANEL_CSS = `
    :host { all: initial; }
    *, ::before, ::after { box-sizing: border-box; }
    .panel {
      --bg: #ffffff; --card: #f7f9f9; --well: #ffffff; --track: #eff3f4; --line: #dfe5e8; --ink: #0f1419; --dim: #536471;
      --hover: rgba(15, 20, 25, .07); --ok: #1f8f50; --bad: #c93226; --pace: #a8380a; --low: #0b5c99; --ask: #fdf1d8; --ask-ink: #6f4300; --ask-line: #dcae55;
      width: 336px; max-width: calc(100vw - 24px); max-height: calc(100vh - 40px); overflow: hidden auto; scrollbar-width: thin; scrollbar-color: color-mix(in srgb, var(--dim) 55%, transparent) transparent;
      border: 1px solid var(--line); border-radius: 20px; color: var(--ink); background: var(--bg);
      box-shadow: 0 16px 40px -12px rgba(0, 0, 0, .35);
      font: 14px/1.5 "Captae Geist", Geist, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", system-ui, sans-serif; -webkit-font-smoothing: antialiased;
    }
    .panel.dark {
      --bg: #16181c; --card: #1f2226; --well: #16181c; --track: #202327; --line: #2f3336; --ink: #e7e9ea; --dim: #8b98a5;
      --hover: rgba(231, 233, 234, .1); --ok: #3ccf82; --bad: #ff7a70; --pace: #ff9a4d; --low: #6cbcf5; --ask: #33260c; --ask-ink: #ffd68c; --ask-line: #7d5d20; color-scheme: dark;
    }
    .appearing { animation: rise 220ms cubic-bezier(.23, 1, .32, 1); }
    @keyframes fade { from { opacity: 0; } }
    .said { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    @keyframes rise { from { opacity: 0; transform: translateY(8px); } }
    p, dl, dd, h3, ul { margin: 0; padding: 0; }
    svg { display: block; flex: none; }
    button { margin: 0; padding: 0; border: 0; font: inherit; color: inherit; background: none; white-space: nowrap; cursor: pointer;
      transition: background-color 120ms ease, color 120ms ease, transform 160ms cubic-bezier(.25, .46, .45, .94); }
    button:active:not(:disabled) { transform: scale(.97); }
    :focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    /* On a filled button the accent is lost in the fill: the ring takes the colour of the text. */
    .capture-btn:focus-visible, .tab[aria-selected="true"]:focus-visible { outline-color: var(--on-fill); outline-offset: -4px; }
    .toggle input:focus-visible { outline-offset: 2px; }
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
    .text-btn { display: block; width: 100%; padding: 9px 0; border-top: 1px solid var(--line); text-align: left; white-space: normal; color: var(--dim); }
    .text-btn:hover { color: var(--ink); }
    .quick-row { display: flex; padding: 0 8px 8px; }
    .quick { position: relative; display: flex; flex: 1 1 auto; align-items: center; justify-content: center; gap: 6px; height: 34px; border-radius: 10px; font-size: 13.5px; color: var(--dim); }
    .quick + .quick::before { content: ""; position: absolute; left: 0; width: 1px; height: 14px; background: var(--line); }
    .copy-box { position: relative; display: flex; flex: 1 1 auto; }
    .copy-box + .quick::before { content: ""; position: absolute; left: 0; width: 1px; height: 14px; background: var(--line); }
    .menu { position: absolute; top: calc(100% + 4px); left: 8px; z-index: 3; min-width: 176px; max-width: 288px; padding: 4px; border: 1px solid var(--line); border-radius: 12px; background: var(--bg); box-shadow: 0 12px 32px -10px rgba(0, 0, 0, .35); }
    .menu-item { display: block; width: 100%; min-height: 36px; padding: 6px 10px; border-radius: 8px; font-size: 14px; text-align: left; white-space: normal; }
    .menu-item:hover:not(:disabled), .menu-item:focus-visible { background: var(--hover); }
    .menu-item:disabled { color: var(--dim); cursor: default; }
    .quick:hover, .quick[aria-expanded="true"] { color: var(--ink); background: var(--hover); }
    .quick[data-state="done"] { color: var(--ok); }
    .quick[data-state="failed"] { color: var(--bad); }
    .tabs { display: grid; grid-template-columns: repeat(3, minmax(max-content, 1fr)); gap: 3px; margin: 0 14px; padding: 3px; border-radius: 13px; background: var(--track); }
    .tab { display: flex; align-items: center; justify-content: center; gap: 6px; height: 34px; padding: 0 6px; border-radius: 10px; font-size: 14px; font-weight: 600; color: var(--dim); }
    .tab:hover { color: var(--ink); }
    .tab[aria-selected="true"] { color: var(--on-fill); background: var(--fill); }
    .card { padding: 14px 16px 16px; }
    .about { display: flex; gap: 12px; }
    .cover { flex: none; width: 60px; height: 80px; border-radius: 10px; object-fit: cover; background: var(--track); }
    .facts { min-width: 0; flex: 1; align-self: center; }
    .hero { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 8px; margin-bottom: 12px; }
    .hero b { font-size: 26px; font-weight: 700; line-height: 1.15; letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
    .hero .unit { margin-right: 4px; font-size: 12.5px; color: var(--dim); }
    .hero .pace, .hero .times { align-self: center; font-size: 13px; line-height: 22px; }
    .title { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 2; margin-bottom: 4px; font-size: 13.5px; line-height: 1.45; overflow-wrap: anywhere; color: var(--ink); }
    .link-btn { min-height: 24px; margin-left: auto; padding: 0 4px; border-radius: 6px; font-size: 12.5px; color: var(--accent); }
    .link-btn:hover:not(:disabled) { text-decoration: underline; text-underline-offset: 3px; }
    .timecode { display: block; font-size: 14.5px; font-weight: 600; line-height: 1.4; letter-spacing: -.01em; font-variant-numeric: tabular-nums; white-space: nowrap; }
    h3 { font-size: 15px; font-weight: 700; }
    .who { overflow: hidden; font-size: 16px; text-overflow: ellipsis; white-space: nowrap; }
    .card > .handle { margin-top: 1px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .skeleton i { display: block; width: 44px; height: 12px; margin: 4px 0; border-radius: 4px; background: var(--track); }
    .skeleton i.big { width: 62px; height: 17px; margin: 5px 0 6px; }
    .skeleton i.line { width: 88%; margin: 9px 0; }
    .skeleton i.short { width: 52%; }
    .since, .card > p { font-size: 13px; color: var(--dim); }
    .since { display: flex; flex-wrap: wrap; align-items: center; gap: 0 8px; }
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
    .times { flex: none; padding: 1px 9px; border-radius: 999px; font-size: 12px; font-weight: 700; background: rgba(128, 140, 150, .2); }
    .times.is-high { color: var(--pace); background: color-mix(in srgb, var(--pace) 14%, transparent); }
    .times.is-low { color: var(--low); background: color-mix(in srgb, var(--low) 14%, transparent); }
    .analysis { display: grid; grid-template-columns: repeat(auto-fit, minmax(88px, 1fr)); gap: 10px 14px; margin: 12px 0 0; padding-top: 12px; border-top: 1px solid rgba(128, 140, 150, .3); }
    .analysis div { display: flex; flex-direction: column; justify-content: space-between; min-width: 0; }
    dl.analysis div:nth-last-child(2) { grid-column-end: span 2; }
    .analysis dt { font-size: 12px; line-height: 1.35; }
    .analysis dd { margin: 0; font-size: 16px; font-weight: 700; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .analysis small { grid-column: 1 / -1; font-size: 12px; color: var(--dim); }
    .bio { margin-top: 6px; max-height: 132px; overflow-y: auto; font-size: 13px; white-space: pre-line; overflow-wrap: anywhere; }
    .stats { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; margin-top: 14px; padding: 12px 0 2px; border-top: 1px solid var(--line); }
    .stats div { min-width: 0; padding-inline: 12px; }
    .stats div:first-child { padding-left: 0; }
    .stats div + div { border-left: 1px solid var(--line); }
    dt { overflow: hidden; text-overflow: ellipsis; font-size: 12.5px; color: var(--dim); }
    dd { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 17px; font-weight: 700; line-height: 1.35; font-variant-numeric: tabular-nums; }
    .stats small { font-size: 12px; color: var(--dim); font-variant-numeric: tabular-nums; }
    /* Stays in reach at the bottom edge when the author's details make the panel longer than the window. */
    .deeds { position: sticky; bottom: 0; display: flex; flex-wrap: wrap; gap: 8px; margin: 14px -16px -16px; padding: 0 16px 16px; background: var(--bg); }
    .deeds::before { content: ""; position: absolute; inset: -14px 0 100%; height: 14px; background: linear-gradient(transparent, var(--bg)); pointer-events: none; }
    .deeds .outline-btn { flex: 1 0 auto; }
    .deeds.three { gap: 6px; }
    .deeds .options { flex: 0 0 40px; padding: 0; }
    .options span { display: none; }
    .deeds.three .outline-btn { padding: 0 11px; }
    .deeds.three [data-action="open"] svg { display: none; }
    .capture-btn, .outline-btn { display: flex; align-items: center; justify-content: center; gap: 3px; height: 40px; border-radius: 999px; font-size: 14px; font-weight: 700; }
    .capture-btn { flex: 1000 1 auto; min-width: 0; padding: 0 14px; overflow: hidden; text-overflow: ellipsis; color: var(--on-fill); font-variant-numeric: tabular-nums;
      background: linear-gradient(to right, var(--fill) var(--done, 100%), var(--rest) var(--done, 100%)); }
    .capture-btn:hover:not(:disabled) { filter: brightness(1.08); }
    .capture-btn:disabled { cursor: default; }
    /* Downloaded already: an outline, so that a filled button always means there is something left to do. */
    .capture-btn.done { border: 1px solid color-mix(in srgb, var(--ok) 55%, var(--line)); color: var(--ink); background: none; }
    .capture-btn.done svg { color: var(--ok); }
    /* Asking whether to download again: neither the filled first download nor the quiet "downloaded". */
    .capture-btn.again { border: 1px solid var(--ask-line); color: var(--ask-ink); background: var(--ask); }
    .capture-btn.again:focus-visible { outline-color: var(--ask-ink); }
    .capture-btn.done:hover:not(:disabled) { filter: none; background: var(--hover); }
    .capture-btn.done:focus-visible { outline-color: var(--accent); outline-offset: -2px; }
    .outline-btn { padding: 0 12px 0 16px; border: 1px solid var(--line); font-weight: 600; }
    .outline-btn:hover { background: var(--hover); }
    .outline-btn:disabled { opacity: .55; cursor: default; }
    .card > .outline-btn { width: 100%; margin-top: 12px; }
    .list { margin-top: 10px; list-style: none; }
    .list.first { margin-top: -6px; }
    .list.first li:first-child { border-top: 0; }
    .list li { display: grid; padding: 8px 0; border-top: 1px solid var(--line); }
    .list a, .list span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; color: inherit; text-decoration: none; font-variant-numeric: tabular-nums; }
    .list a:hover { text-decoration: underline; text-underline-offset: 3px; }
    .list small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.5px; color: var(--dim); }
    .file { display: flex; align-items: center; gap: 8px; min-width: 0; min-height: 24px; border-radius: 6px; text-align: left; }
    .file > span { flex: 1; min-width: 0; }
    .file svg { color: var(--dim); }
    .file:hover svg { color: var(--ink); }
    .shows { cursor: pointer; }
    .bad, .card > p.bad { color: var(--bad); }
    .problem { display: flex; align-items: center; gap: 4px; flex: 1 0 100%; font-size: 13px; line-height: 1.45; color: var(--bad); }
    .problem span { flex: 1; min-width: 0; max-height: 76px; overflow-y: auto; overflow-wrap: anywhere; }
    .problem .icon-btn { width: 28px; height: 28px; }
    .empty { padding: 14px 0 4px; }
    .collapsed { width: auto; max-width: min(336px, calc(100vw - 24px)); border-radius: 20px; }
    .mini { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; min-height: 38px; padding: 4px 14px 4px 11px; font-size: 13.5px; font-weight: 600; font-variant-numeric: tabular-nums; }
    .mini b { display: inline-flex; align-items: center; gap: 3px; font-size: 15px; }
    .mini time { font-size: 12.5px; font-weight: 500; color: var(--dim); }
    .mini-state { display: inline-flex; align-items: center; gap: 3px; font-size: 12.5px; font-weight: 500; color: var(--dim); }
    .mini .mini-state.done { color: var(--ok); }
    .mini .mini-state svg { color: inherit; }
    .mini:hover { background: var(--hover); }
    .mini svg { color: var(--accent); }
    @media (prefers-reduced-motion: reduce) { .appearing { animation: fade 220ms ease; } .toggle input::after { transition: none; } button:active:not(:disabled) { transform: none; } }
  `;

  // Home feeds, searches and profiles: a work may be playing there, but the page itself is not about one.
  function isListPage() {
    const url = location.href;
    if (!FBIGParser.isVideoOrPostUrl(url) || FBIGParser.profileKey(url)) return true;
    if (FBIGParser.extractTargetId(url) || isUnresolvedShare(url)) return false;
    return ['tiktok', 'douyin', 'kuaishou'].includes(metaPlatform) || metaPlatform === 'facebook' && /^\/watch\/?$/.test(location.pathname);
  }
  function renderBadge(result) {
    const activeKey = FBIGParser.canonicalizePostUrl(result?.url || location.href);
    const playLabel = supportsMetaPlayCounts && formatMetaPlayCount(FBIGParser.extractTargetId(result?.url || location.href));
    // Away from a single work, the panel is about the signed-in account, or about the profile being viewed.
    const site = !result && isListPage();
    if ((!result && !playLabel && !(site && panelEverywhere)) || dismissedForUrl === activeKey) {
      removeBadge();
      return;
    }

    if (!site && !FBIGParser.isVideoOrPostUrl(result?.url || location.href)) {
      removeBadge();
      return;
    }

    if (isDownloading && document.getElementById(BADGE_ID)) {
      pendingRender = { result };
      return;
    }
    if (panelDragging) return;

    const viewer = readAccount(FBIGParser.detectPlatform(location.href));
    const viewed = site ? FBIGParser.profileKey(location.href)?.split('/')[1] : null;
    const subjectKey = site ? viewed && viewed !== viewer?.key ? viewed : viewer?.key || null : null;
    const subject = subjectKey ? authors.get(subjectKey) : null;
    const dark = isDarkPage();
    const relative = result && tr('{time}发布', { time: relativeTime(new Date(result.unix * 1000)) });
    // The page is scanned often; redraw only when something shown has changed, so that
    // feedback such as "copied" and the keyboard focus are not wiped out.
    const shownId = result ? String(result.targetId || FBIGParser.extractTargetId(result.url || location.href) || '') : '';
    const aiWork = shownId && globalThis.traceflowSendToAI && (Boolean(globalThis.traceflowWorkVideo?.(shownId)) ||
      openedWork() === shownId && Boolean(playLabel || mediaCache.get(shownId)?.mediaType === 'video'));
    const options = shownId && globalThis.traceflowHasOptions?.(shownId) || '';
    const fingerprint = JSON.stringify([uiLanguage(), activeKey, playLabel, Boolean(aiWork), options, site, subjectKey, subject, subject && analyseAuthor(subject), !subject && instagramPaused() && Math.ceil((instagramPausedUntil - Date.now()) / 60000), !subject && instagramPages.get(`/${subjectKey}/reels/`), !subject && facebookPages.get(subjectKey), panelEverywhere, relative, result?.dateTimeStr, result?.source, collectedCount,
      autoCollectEnabled, panelCollapsed, dark, readAccount(FBIGParser.detectPlatform(location.href)), panelTab, panelSettings, panelLists, [...openAuthors], authorFor(String(result?.targetId || ''), result?.url), workStatsById.get(String(result?.targetId || FBIGParser.extractTargetId(result?.url || location.href))), panelLists.downloads.map(isUnknown), result && getDownloadButtonLabel(result), downloadState(nameOfResult(result)), askedAgain, problem]);
    let host = document.getElementById(BADGE_ID);
    if (host?.dataset.shown === fingerprint) return;
    // An open menu is not pulled away by numbers that come in; another work closes it.
    if (openCopyMenu) {
      if (host && openCopyMenu.name === nameOfResult(result)) { openCopyMenu.late = true; return; }
      openCopyMenu.close(false);
    }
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
    if ((host.dataset.current || '') !== shownId) {
      host.dataset.current = shownId;
      globalThis.traceflowPanelMoved?.();
    }
    const work = result ? openedWork() : '';
    if ((host.dataset.work || '') !== work) {
      host.dataset.work = work;
      if (supportsMetaPlayCounts) scheduleMetaCards();
    }
    const focused = shadow.activeElement?.dataset.action;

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
    const copyMenu = (items) => {
      const box = make('div', 'copy-box');
      const opener = button('copy', 'quick', tr('复制'), 'copy');
      opener.append(drawIcon('fold', 12));
      opener.setAttribute('aria-haspopup', 'menu');
      opener.setAttribute('aria-expanded', 'false');
      let menu = null;
      const outside = (event) => { if (!event.composedPath().includes(box)) close(false); };
      const close = (back) => {
        menu?.remove();
        menu = null;
        if (openCopyMenu?.late) setTimeout(drawn, 1500); // after "copied" has been seen
        openCopyMenu = null;
        opener.setAttribute('aria-expanded', 'false');
        document.removeEventListener('pointerdown', outside, true);
        if (back) opener.focus();
      };
      const copy = async (value) => {
        const copied = await navigator.clipboard.writeText(value).then(() => true, () => false);
        opener.dataset.state = copied ? 'done' : 'failed';
        opener.firstChild.replaceWith(drawIcon(copied ? 'tick' : 'alert', 16));
        opener.children[1].textContent = copied ? tr('已复制') : tr('复制失败');
        say(opener.children[1].textContent);
        setTimeout(() => {
          delete opener.dataset.state;
          opener.firstChild.replaceWith(drawIcon('copy', 16));
          opener.children[1].textContent = tr('复制');
        }, 1400);
      };
      opener.addEventListener('click', () => {
        if (menu) { close(false); return; }
        menu = make('div', 'menu');
        menu.setAttribute('role', 'menu');
        for (const [action, label, read] of items) {
          const item = button(action, 'menu-item', label);
          item.setAttribute('role', 'menuitem');
          item.disabled = !read();
          item.addEventListener('click', () => { const value = read(); close(true); copy(value); });
          menu.append(item);
        }
        box.append(menu);
        opener.setAttribute('aria-expanded', 'true');
        document.addEventListener('pointerdown', outside, true);
        openCopyMenu = { name: nameOfResult(result), close };
        menu.querySelector('button:not(:disabled)')?.focus();
      });
      box.addEventListener('keydown', (event) => {
        if (!menu) return;
        const able = [...menu.querySelectorAll('button:not(:disabled)')];
        const at = able.indexOf(shadow.activeElement);
        const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: able.length - 1 }[event.key];
        if (event.key === 'Tab') { close(false); return; }
        if (event.key !== 'Escape' && next === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Escape') close(true); else able[(next + able.length) % able.length]?.focus();
      });
      box.append(opener);
      return box;
    };
    // Kept outside the panel's redraws, so that what is said is not lost with them.
    const said = shadow.querySelector('.said') || make('p', 'said');
    said.setAttribute('role', 'status');
    const say = (text) => { said.textContent = text; };
    const setCollapsed = (value) => {
      panelCollapsed = value;
      if (!chrome.runtime?.id) { showStalePanel(); return; }
      renderBadge(result);
      chrome.storage?.local?.set({ [PANEL_COLLAPSED_KEY]: value }).catch(() => {});
      document.getElementById(BADGE_ID)?.shadowRoot.querySelector(value ? '[data-action="expand"]' : '[data-action="minimize"]')?.focus();
    };

    const style = document.createElement('style');
    style.textContent = PANEL_CSS;
    const root = make('section', `panel${dark ? ' dark' : ''}${appearing ? ' appearing' : ''}${panelCollapsed ? ' collapsed' : ''}`);
    root.setAttribute('aria-label', tr('溯光：当前作品'));
    const [fill, onFill, accentDark, accentLight] = PLATFORM_COLORS[FBIGParser.detectPlatform(location.href)] || PLATFORM_COLORS.x;
    for (const [key, value] of Object.entries({ '--fill': fill, '--on-fill': onFill, '--accent': dark ? accentDark : accentLight, '--rest': `color-mix(in srgb, ${fill} 62%, ${onFill === '#ffffff' ? '#000' : '#fff'})` })) root.style.setProperty(key, value);
    for (const old of [...shadow.children]) if (old !== said) old.remove();
    shadow.append(style, root);
    if (!said.isConnected) shadow.append(said);

    const workId = String(result?.targetId || FBIGParser.extractTargetId(result?.url || location.href));
    if (panelCollapsed) {
      const open = button('expand', 'mini', result ? '' : playLabel || viewer?.name || tr('溯光'), 'expand', 14);
      if (result) {
        const [plays, name] = [playsOf(workId), nameOfResult(result)];
        const state = downloadState(name);
        const lost = !state && downloadRecords.some((record) => isUnknown(record) && nameOfRecord(record) === name);
        const status = make('span', `mini-state ${state}`, state === 'running' ? tr('下载中') : state === 'done' ? askedAgain === name ? tr('再次下载？') : tr('已下载') : lost ? '' : tr('未下载'));
        if (state === 'done') status.prepend(drawIcon('tick', 13));
        open.lastChild.replaceWith(...(plays == null ? [] : [make('b', '', typeof plays === 'number' ? compactNumber.format(plays) : String(plays))]), make('time', '', result.dateTimeStr), ...(status.textContent ? [status] : []));
        if (plays != null) open.children[1].prepend(drawIcon('play', 13));
      }
      open.title = tr('展开溯光面板');
      open.addEventListener('click', () => setCollapsed(false));
      root.append(open);
      placePanel();
      if (focused === 'expand') open.focus({ preventScroll: true });
      return;
    }

    const platformId = FBIGParser.detectPlatform(location.href);
    const platform = { ...PLATFORM_NAMES, douyin: tr('抖音'), kuaishou: tr('快手'), xiaohongshu: tr('小红书') }[platformId];
    const redraw = () => renderBadge(result);

    // Account, platform, settings, minimise.
    const head = make('header');
    const me = readAccount(platformId);
    const avatar = make('span', 'avatar', [...new Intl.Segmenter().segment(me?.name || tr('溯光'))][0].segment.toUpperCase());
    if (me?.avatar) {
      avatar.append(panelPicture(me.avatar, 'photo'));
    }
    const name = make('b', '', me?.name || tr('溯光'));
    name.title = me ? tr('当前网页登录的账号：{name}', { name: me.name }) : 'TraceFlow';
    const settingsBtn = button('settings', 'icon-btn', tr('设置'), 'settings', 18);
    settingsBtn.setAttribute('aria-expanded', String(panelSettings));
    settingsBtn.addEventListener('click', () => { panelSettings = !panelSettings; redraw(); });
    const minimizeBtn = button('minimize', 'icon-btn', tr('收起'), 'minimize', 18);
    minimizeBtn.addEventListener('click', () => setCollapsed(true));
    head.append(avatar, name, make('span', 'chip', platform), settingsBtn, minimizeBtn);
    head.title = tr('按住拖动，双击回到右下角');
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
      toggle.append(make('span', '', tr('自动采集浏览过的作品')), input);
      const hide = button('close', 'text-btn', site ? tr('这个页面先不显示面板') : tr('这条作品不再显示面板'));
      hide.addEventListener('click', () => {
        dismissedForUrl = activeKey;
        panelSettings = false;
        removeBadge();
        if (supportsMetaPlayCounts) scheduleMetaCards();
      });
      const everywhere = make('label', 'toggle');
      const all = make('input');
      all.type = 'checkbox';
      all.dataset.action = 'everywhere';
      all.setAttribute('role', 'switch');
      all.checked = panelEverywhere;
      all.addEventListener('change', () => {
        panelEverywhere = all.checked;
        chrome.storage?.local?.set({ [PANEL_EVERYWHERE_KEY]: all.checked }).catch(() => {});
        redraw();
      });
      everywhere.append(make('span', '', tr('在首页和个人主页也显示')), all);
      box.append(toggle, everywhere, hide);
      root.append(box);
    }

    // Quick actions.
    const quick = make('div', 'quick-row');
    const aiBtn = button('ai', 'quick', tr('打开 AI'), 'ai');
    aiBtn.addEventListener('click', async () => {
      const reply = await chrome.runtime.sendMessage({ t: 'open', target: { page: 'agent' } }).catch(() => null);
      if (reply?.ok) return;
      aiBtn.lastChild.textContent = tr('应用未打开');
      setTimeout(() => { aiBtn.lastChild.textContent = tr('打开 AI'); }, 1800);
    });
    const counts = workStatsById.get(workId) || {};
    const plays = playsOf(workId);
    // One place for everything that can be copied. What it copies is read when it is chosen.
    const copies = [
      ...(result ? [['copy-time', tr('复制时间'), () => result.dateTimeStr]] : []),
      ['copy-link', tr('复制链接'), () => FBIGParser.savedUrl(result?.url || location.href)],
      ...(result ? [['copy-caption', tr('复制文案'), () => counts.caption || counts.title || ''],
        // One row for a spreadsheet: time, author, plays, likes, comments, link.
        ['copy-row', tr('复制一行数据'), () => [result.dateTimeStr, authorName(workId, result.url), plays, counts.likes, counts.comments, FBIGParser.savedUrl(result.url || location.href)]
          .map((value) => String(value ?? '').replace(/\s+/g, ' ').trim()).join('\t')]] : [])
    ];
    quick.append(copyMenu(copies), aiBtn);
    root.append(quick);

    // Three views, one filled tab.
    const tabs = make('div', 'tabs');
    tabs.setAttribute('role', 'tablist');
    const TABS = [['work', tr('数据§面板标签页'), 'chart'], ['collected', collectedCount ? tr('采集 {count}§面板标签页', { count: collectedCount > 999 ? '999+' : collectedCount }) : tr('采集§面板标签页'), 'collect'], ['downloads', tr('下载§面板标签页'), 'download']];
    TABS.forEach(([id, label, iconName], index) => {
      const tab = button(`tab-${id}`, 'tab', label, iconName, 15);
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(panelTab === id));
      tab.id = `tab-${id}`;
      tab.setAttribute('aria-controls', 'view');
      tab.tabIndex = panelTab === id ? 0 : -1;
      const show = (next) => {
        panelTab = next;
        askAgain('');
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

    const openBtn = button('open', 'outline-btn', tr('打开工作台'));
    openBtn.append(drawIcon('next', 15));
    // From the notice that the list is full, straight to that list.
    openBtn.addEventListener('click', () => chrome.runtime.sendMessage({ t: 'tracecut-open', ...(panelTab === 'collected' && collectedCount >= MAX_COLLECTED ? { tab: 'collected' } : {}) }).catch(() => {}));
    // The outline of a profile while it is being read, so that the panel does not double in height afterwards.
    const skeleton = () => {
      const box = make('div', 'skeleton');
      box.setAttribute('aria-hidden', 'true');
      const cells = (className, count) => {
        const grid = make('div', className);
        for (let index = 0; index < count; index++) { const cell = make('div'); cell.append(make('i'), make('i', 'big')); grid.append(cell); }
        return grid;
      };
      box.append(cells('stats', 3), cells('analysis', 5), make('i', 'line'), make('i', 'line'), make('i', 'line short'));
      return box;
    };
    const card = make('div', 'card');
    card.id = 'view';
    card.setAttribute('role', 'tabpanel');
    card.setAttribute('aria-labelledby', `tab-${panelTab}`);
    root.append(card);
    const restoreFocus = () => { placePanel(); if (focused) shadow.querySelector(`[data-action="${focused}"]`)?.focus(); };

    if (panelTab !== 'work') {
      const collected = panelTab === 'collected';
      const full = autoCollectEnabled && collectedCount >= MAX_COLLECTED;
      const about =
        make('p', collected && full ? 'bad' : '', collected ? full ? tr('采集已满（{count} 条），新看的作品不再记录。打开工作台，在「采集库」里导出或清空。', { count: MAX_COLLECTED }) : (autoCollectEnabled ? tr('浏览作品时自动记下时间和链接。') : tr('自动采集已暂停，可以在右上角设置里打开。')) : tr('完成的下载会自动登记到素材库。'));
      // The tab says what this is. The words are for an empty list, or for when something needs saying.
      if (!panelLists[panelTab].length || collected && (full || !autoCollectEnabled)) card.append(about);
      if (collected && full) card.append(openBtn);
      const list = make('ul', `list${card.childElementCount ? '' : ' first'}`);
      for (const item of panelLists[panelTab]) {
        const row = make('li');
        if (collected) {
          const link = make('a', '', collectedName(item));
          link.title = link.textContent;
          if (/^https?:/.test(item.url)) Object.assign(link, { href: item.url, target: '_blank', rel: 'noopener noreferrer' });
          row.append(link, make('small', '', [item.dateTimeStr, link.textContent.startsWith(tr(PLATFORM_NAMES[item.platform] || '')) ? '' : tr(PLATFORM_NAMES[item.platform] || '')].filter(Boolean).join(' · ')));
        } else {
          const gone = item.exists === false;
          const state = item.state === 'interrupted' ? item.error === 'USER_CANCELED' ? tr('已取消') : tr('下载失败') : item.state === 'complete' && gone ? tr('本地文件已删除') : item.sync === 'imported' ? tr('已入素材库') : item.state === 'complete' ? tr('已保存') : item.state === 'erased' ? tr('浏览器记录已清除') : isUnknown(item) ? tr('状态未知') : tr('下载中');
          const file = item.path?.split(/[\\/]/).pop() || '';
          const name = item.title || file || tr('未命名下载');
          const small = make('small', '', [state, item.title && !file.startsWith(item.title) ? file : ''].filter(Boolean).join(' · '));
          const canShow = item.state === 'complete' && !gone && Number.isInteger(item.id);
          const line = canShow ? button(`show-${item.id}`, 'file', name, 'folder', 16) : make('span', '', name);
          line.title = canShow ? `${tr('在文件夹中显示')}\n${name}` : name;
          if (canShow) {
            line.append(line.firstChild);
            row.className = 'shows';
            row.addEventListener('click', async () => {
              const reply = await chrome.runtime.sendMessage({ t: 'download-show', id: item.id }).catch(() => null);
              if (reply?.ok) return;
              small.textContent = tr('找不到文件，可能已移动或删除');
              small.className = 'bad';
              say(small.textContent);
            });
          }
          row.append(line, small);
        }
        list.append(row);
      }
      card.append(list.children.length ? list : '', ...(collected && full ? [] : [openBtn]));
      restoreFocus();
      return;
    }

    if (site) {
      const own = !viewed || viewed === viewer?.key;
      // Signed in, but the account's name has not been read yet.
      const known = viewer || instagramViewer;
      // Someone else's profile says whose it is: the name, then the account.
      const handle = own ? '' : String(subject?.handle || (/^(?:instagram|tiktok|x|facebook)$/.test(platformId) && !/^\d+$/.test(viewed || '') ? viewed : '') || '').replace(/^@+/, '');
      const who = own ? '' : subject?.name || (handle && '@' + handle);
      const heading = make('h3', who ? 'who' : '', !known && !viewed ? (platformId === 'kuaishou' ? tr('在看快手') : tr('没有读到登录的账号')) : own ? tr('我的账号') : who || tr('当前主页'));
      heading.title = heading.textContent;
      card.append(heading);
      if (who && subject?.name && handle && handle !== subject.name) card.append(Object.assign(make('p', 'handle', '@' + handle), { title: '@' + handle }));
      if (platformId === 'xiaohongshu' && viewer?.key && subjectKey === viewer.key && subject?.followers == null) {
        const go = make('a', 'outline-btn', tr('打开我的主页'));
        go.href = `https://www.xiaohongshu.com/user/profile/${viewer.key}`;
        go.append(drawIcon('next', 15));
        if (subject?.bio) card.append(make('p', 'bio', subject.bio));
        card.append(make('p', '', tr('打开一次你的主页，这里就会显示粉丝、关注和获赞，以后都会记住。')), go);
        restoreFocus();
        return;
      }
      if (!subject) {
        const waiting = metaPlatform === 'instagram' && !instagramBlocked && subjectKey && instagramPages.get(`/${subjectKey}/reels/`) !== 'done' ||
          metaPlatform === 'facebook' && facebookPages.has(subjectKey) && facebookPages.get(subjectKey) !== 'done';
        card.append(make('p', '', !known && !viewed ? (platformId === 'kuaishou' ? tr('快手网页不提供登录账号的信息。打开一个作品，这里会显示它的数据和下载按钮。') : tr('在这个网页登录后，这里会显示你的账号和数据。')) : metaPlatform === 'instagram' && instagramPaused() ? tr('Instagram 暂时限制了读取，约 {n} 分钟后自动重试。', { n: Math.max(1, Math.ceil((instagramPausedUntil - Date.now()) / 60000)) }) : waiting ? tr('正在读取数据…') : tr('这个网页没有提供账号的粉丝数据。')), ...(waiting && !instagramPaused() ? [skeleton()] : []), openBtn);
        card.setAttribute('aria-busy', String(Boolean(waiting)));
        restoreFocus();
        return;
      }
      const totals = make('dl', 'stats');
      const total = (label, value) => {
        if (value == null) return;
        const cell = make('div');
        const figure = make('dd', '', typeof value === 'number' ? compactNumber.format(value) : value);
        figure.title = typeof value === 'number' ? fullNumber.format(value) : value;
        cell.append(make('dt', '', label), figure);
        totals.append(cell);
      };
      total(tr('粉丝'), subject.followers);
      total(tr('关注§数据'), subject.following);
      total(tr('作品§数据'), subject.works);
      total(tr('获赞'), subject.likes);
      card.append(totals);
      const found = analyseAuthor(subject);
      if (found) card.append(analysisGrid(found));
      if (subject.bio) card.append(make('p', 'bio', subject.bio));
      card.append(openBtn);
      restoreFocus();
      return;
    }

    const stats = make('dl', 'stats');
    // Large numbers are shortened to fit; the exact one is in the tooltip.
    const stat = (label, value, share) => {
      if (value == null) return;
      const cell = make('div');
      const figure = make('dd', '', typeof value === 'number' ? (value >= 1e5 ? compactNumber.format(value) : fullNumber.format(value)) : String(value));
      figure.title = `${label} ${typeof value === 'number' ? fullNumber.format(value) : value}`;
      cell.append(make('dt', '', label), figure);
      if (typeof share === 'number' && share > 0 && typeof plays === 'number' && plays > 0) cell.append(make('small', '', `${(share / plays * 100).toFixed(share / plays < 0.1 ? 1 : 0)}%`));
      stats.append(cell);
    };
    stat(tr('点赞'), counts.likes, counts.likes);
    stat(tr('评论'), counts.comments, counts.comments);
    // First what the work is doing: plays, plays an hour, and how that compares with this author's usual work.
    const author = result && authorFor(workId, result.url);
    const hero = make('div', 'hero');
    if (plays != null) {
      const figure = make('b', '', typeof plays === 'number' ? compactNumber.format(plays) : String(plays));
      const label = platformId === 'x' ? tr('浏览§数据') : tr('播放§数据');
      figure.title = `${label} ${typeof plays === 'number' ? fullNumber.format(plays) : plays}`;
      hero.append(figure, make('span', 'unit', label));
      const rate = result && (idCache.has(workId) || platformId !== 'instagram') ? hourlyPlays(workId, result.unix) : '';
      if (rate) hero.append(Object.assign(make('span', 'pace', rate), { title: tr('发布以来平均每小时的播放量') }));
      const times = author && analyseAuthor(author, workId)?.times;
      if (times != null) hero.append(timesLabel(times));
      card.append(hero);
    }
    if (!result) {
      card.append(stats, openBtn);
      restoreFocus();
      return;
    }

    // Which work this is: cover, caption, then the time.
    const about = make('div', 'about');
    if (counts.cover) {
      about.append(panelPicture(counts.cover, 'cover'));
    }
    const facts = make('div', 'facts');
    if (counts.title) {
      const title = make('p', 'title', counts.title);
      title.title = counts.title;
      facts.append(title);
    }
    const dateLine = make('time', 'timecode', result.dateTimeStr);
    dateLine.dateTime = result.dateTimeStr.replace(' ', 'T');
    dateLine.title = tr('时间来源：{source}', { source: localize(result.source) });
    const since = make('p', 'since', relative);
    // The other sites' pictures are not among the addresses the download message accepts.
    if (counts.cover && ['instagram', 'facebook', 'tiktok', 'x'].includes(platformId)) {
      const coverBtn = button('cover', 'link-btn', tr('下载封面'));
      const work = nameOfResult(result) || workId;
      const now = () => document.getElementById(BADGE_ID)?.shadowRoot.querySelector(`[data-action="cover"][data-work="${CSS.escape(work)}"]`);
      coverBtn.dataset.work = work;
      coverBtn.disabled = busyCovers.has(work);
      coverBtn.addEventListener('click', async () => {
        if (busyCovers.has(work)) return;
        busyCovers.add(work);
        coverBtn.disabled = true;
        const extension = FBIGParser.imageUrlExtension(counts.cover) || 'jpg';
        const prefix = { instagram: 'ig', facebook: 'fb', tiktok: 'tk', x: 'x' }[platformId];
        // No page address with it: a cover does not make the work count as downloaded.
        const reply = await traceflowDownloads.ask({ type: 'DOWNLOAD_VIDEO', url: counts.cover, title: captionOf(result), filename: `${prefix}-${result.ymd}-${workId}-cover.${extension}` }).catch(() => null);
        const reason = localize(reply?.label === '失败' && reply.error || reply?.label || reply?.error) || tr('下载失败');
        // The button that is there now, if the same work is still shown.
        const shown = now();
        if (shown) {
          shown.lastChild.textContent = reply?.ok ? tr('已保存') : tr('下载失败');
          shown.title = reply?.ok ? '' : reason;
          say(reply?.ok ? tr('已保存') : reason);
        }
        setTimeout(() => {
          busyCovers.delete(work);
          const later = now();
          if (later) { later.disabled = false; later.lastChild.textContent = tr('下载封面'); }
        }, 1800);
      });
      since.append(coverBtn);
    }
    facts.append(dateLine, since);
    about.append(facts);

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'capture-btn';
    const openName = nameOfResult(result);
    const state = downloadState(openName);
    dlBtn.textContent = state === 'running' ? tr('下载中') : state === 'done' ? askedAgain === openName ? tr('再次下载？') : tr('已下载') : options === 'images' && getDownloadButtonLabel(result) === tr('下载原片') ? tr('下载图文') : getDownloadButtonLabel(result);
    dlBtn.disabled = isDownloading || state === 'running'; // one at a time, also in a panel that was drawn anew
    if (state === 'done') { dlBtn.classList.add(askedAgain === openName ? 'again' : 'done'); dlBtn.prepend(drawIcon('tick', 15)); }
    dlBtn.addEventListener('click', async () => {
      if (isDownloading) return;
      // Downloaded before: the first click asks, the second one within five seconds downloads again.
      if (state === 'done' && askedAgain !== openName) {
        askAgain(openName);
        redraw();
        document.getElementById(BADGE_ID)?.shadowRoot.querySelector('[data-action="download"]')?.focus();
        return;
      }
      askAgain('');
      problem = { name: '', text: '' };
      card.querySelector('.problem')?.remove();
      dlBtn.classList.remove('done', 'again');
      isDownloading = true;
      pendingRender = null;
      dlBtn.disabled = true;
      dlBtn.textContent = '0%';
      say(tr('正在下载'));
      let spoken = 0;
      try {
        const outcome = await executePageDownload(result, (percent) => {
          dlBtn.textContent = percent + '%';
          dlBtn.style.setProperty('--done', `${percent}%`);
          // Every quarter is enough to follow by ear.
          if (percent < 100 && percent >= spoken + 25) { spoken = percent - percent % 25; say(`${spoken}%`); }
        });
        if (outcome?.ok) await sleep(200);
        if (outcome?.ok && openName) { savedHere.set(openName, Date.now()); countDone(); }
        const reason = localize(outcome?.ok || outcome?.label !== '失败' ? outcome?.label || outcome?.error : outcome.error || outcome.label);
        dlBtn.textContent = outcome?.ok ? reason || tr('已保存') : tr('失败');
        // The reason stays below the button until it is closed, tried again or another work is opened.
        if (!outcome?.ok) problem = { name: openName, text: !reason || reason === tr('失败') ? tr('下载失败，请重试') : reason };
      } catch {
        dlBtn.textContent = tr('失败');
        problem = { name: openName, text: tr('下载失败，请重试') };
      } finally {
        activeDownloadProgress = null;
      }
      say(problem.text || dlBtn.textContent);
      setTimeout(() => {
        isDownloading = false;
        const next = pendingRender ? pendingRender.result : lastResult;
        pendingRender = null;
        const host = document.getElementById(BADGE_ID);
        if (host) host.dataset.shown = '';
        renderBadge(next);
      }, 1800);
    });

    dlBtn.dataset.action = 'download';
    card.append(about);
    if (author) {
      const key = author.handle || author.name;
      const open = openAuthors.has(key);
      const box = make('div', 'author');
      const top = make('div', 'author-top');
      const who = make('b', '', author.name || author.handle);
      who.title = [author.name, author.handle].filter(Boolean).join(' ');
      top.append(who);
      if (author.bio || author.joined || author.place || analyseAuthor(author, workId)) {
        const more = button('author', 'more', open ? tr('收起§作者资料') : tr('展开§作者资料'));
        more.append(drawIcon(open ? 'expand' : 'fold', 12));
        more.setAttribute('aria-expanded', String(open));
        more.addEventListener('click', () => { if (open) openAuthors.delete(key); else openAuthors.add(key); redraw(); });
        top.append(more);
      }
      const line = open ? authorLine(author, true, 13) : authorLine({ followers: author.followers, following: author.following }, false, 13);
      box.append(top, ...(line.childElementCount ? [line] : []));
      const found = analyseAuthor(author, workId);
      if (open && author.bio) box.append(make('p', 'bio', author.bio));
      if (open && found) box.append(analysisGrid(found));
      card.append(box);
    }
    if (stats.children.length) card.append(stats);
    const deeds = make('div', 'deeds');
    openBtn.firstChild.textContent = tr('工作台');
    deeds.append(dlBtn);
    if (options) {
      const more = button('options', 'outline-btn options', '', 'fold', 16);
      more.setAttribute('aria-label', tr('更多下载选项'));
      more.title = tr('清晰度、只要声音、封面图');
      more.setAttribute('aria-haspopup', 'menu');
      more.setAttribute('aria-expanded', 'false');
      more.dataset.work = workId;
      const now = () => document.getElementById(BADGE_ID)?.shadowRoot.querySelector(`[data-action="options"][data-work="${CSS.escape(workId)}"]`);
      more.addEventListener('click', (event) => globalThis.traceflowOpenOptions?.(workId, now, event.detail === 0));
      deeds.append(more);
    }
    if (aiWork) {
      const sendBtn = button('send-ai', 'outline-btn', tr('发给 AI'), 'ai', 15);
      sendBtn.title = tr('让应用整理这个视频，放进剪贴板');
      // The card with the steps can take a moment to come: the button answers at once.
      sendBtn.addEventListener('click', async () => {
        sendBtn.disabled = true;
        say(tr('正在准备发给 AI'));
        try { await globalThis.traceflowSendToAI(workId, counts.title); } finally { sendBtn.disabled = false; }
      });
      deeds.classList.add('three');
      deeds.append(sendBtn);
    }
    deeds.append(openBtn);
    if (problem.text && problem.name === openName) {
      const note = make('p', 'problem');
      const close = button('close-problem', 'icon-btn', tr('关闭'), 'close', 14);
      close.addEventListener('click', () => { problem = { name: '', text: '' }; redraw(); });
      note.append(make('span', '', problem.text), close);
      deeds.append(note);
    }
    card.append(deeds);
    restoreFocus();
  }

  // The last result, unless another work has been opened since and has not been read yet.
  function currentResult() {
    const platform = FBIGParser.detectPlatform(location.href);
    const active = {
      tiktok: () => detectActiveTikTokContext()?.id === (lastTikTokId ?? undefined),
      douyin: () => detectActiveDouyinContext()?.id === (lastDouyinId ?? undefined),
      kuaishou: () => detectActiveKuaishouContext()?.id === (lastKuaishouId ?? undefined),
      x: () => detectActiveXContext()?.id === (lastXId ?? undefined)
    }[platform];
    return location.href === lastUrl && (!active || active()) && (detectActiveMetaContext()?.id || null) === lastMetaId ? lastResult : null;
  }

  // The language is known, or was changed: write everything that is on the page again.
  globalThis.traceflowDark = isDarkPage;
  // What the cards of extension/content.js call a work in a feed, where the tab only names the site.
  globalThis.traceflowWorkName = (id) => {
    const stats = workStatsById.get(String(id));
    return FBIGParser.meaningfulTitle(stats?.title || stats?.caption || '').slice(0, 200) || authorName(String(id));
  };
  globalThis.traceflowTextChanged = () => {
    if (!chrome.runtime?.id) return;
    for (const badge of document.querySelectorAll('.traceflow-work-meta')) { delete badge.dataset.metadata; delete badge.dataset.shown; }
    if (supportsMetaPlayCounts) scheduleMetaCards();
    if (PLATFORM_CARDS) schedulePlatformCards();
    if (document.getElementById(BADGE_ID)) renderBadge(lastResult);
  };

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
      if (currentPlatform === 'instagram') { loadProfilePages(); loadMyAccount(); }
      scheduleMetaCards();
    }
    const currentTkId = currentPlatform === 'tiktok' ? detectActiveTikTokContext()?.id || null : null;
    const currentDyId = currentPlatform === 'douyin' ? detectActiveDouyinContext()?.id || null : null;
    const currentKsId = currentPlatform === 'kuaishou' ? detectActiveKuaishouContext()?.id || null : null;
    const currentXId = currentPlatform === 'x' ? detectActiveXContext()?.id || null : null;
    const currentMetaId = detectActiveMetaContext()?.id || null;

    if (
      location.href !== lastUrl ||
      (currentPlatform === 'tiktok' && currentTkId !== lastTikTokId) ||
      (currentPlatform === 'douyin' && currentDyId !== lastDouyinId) ||
      (currentPlatform === 'kuaishou' && currentKsId !== lastKuaishouId) ||
      (currentPlatform === 'x' && currentXId !== lastXId) ||
      currentMetaId !== lastMetaId
    ) {
      lastUrl = location.href;
      lastTikTokId = currentTkId;
      lastDouyinId = currentDyId;
      lastKuaishouId = currentKsId;
      lastXId = currentXId;
      lastMetaId = currentMetaId;
      dismissedForUrl = null;
      lastResult = null;
      pendingRender = null;
      askAgain('');
      problem = { name: '', text: '' };
    }

    const res = extractForCurrentUrl();
    if (res) {
      lastResult = res;
      renderBadge(res);
      recordResult(res);
    } else if (isListPage()) {
      renderBadge(null);
    } else if (currentPlatform === 'facebook' || currentPlatform === 'instagram') {
      renderBadge(null);
      fallbackFetchCurrentUrl(location.href);
    } else {
      // If still not found on a video/reel page, trigger single-URL fetch fallback
      const currentUrl = location.href;
      if (!lastResult) removeBadge();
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
      showStalePanel();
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
    } else if (supportsMetaPlayCounts && (detectActiveMetaContext()?.id || null) !== lastMetaId) {
      scheduleScan(150);
    }
  }, 450);

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'GET_XIAOHONGSHU_NOTE') {
      if (!xiaohongshuNotes.has(message.id)) scanInitialScripts();
      sendResponse(xiaohongshuNotes.get(message.id) || playingXiaohongshuNote(message.id));
      return false;
    }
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
      const known = supportsMetaPlayCounts && expected && FBIGParser.detectPlatform(message.url) === metaPlatform ? mediaCache.get(expected) : null;
      if (known && (known.videoUrl || known.imageUrls?.length)) {
        const { title } = workStatsById.get(expected) || {};
        sendResponse({ ok: true, url: message.url, result: { ...idCache.get(expected), ...known, targetId: expected, url: message.url, title: title || expected } });
        return false;
      }
      if (!expected || expected !== idFor(location.href) || FBIGParser.detectPlatform(location.href) !== FBIGParser.detectPlatform(message.url)) {
        sendResponse({ok:false});
        return false;
      }
      (async () => {
        const parsed = extractForCurrentUrl();
        const media = await resolveMediaForCurrentPage(expected);
        if ((!media?.imageUrls?.length && !media?.videoUrl) || idFor(location.href) !== expected) return {ok:false};
        return {ok:true, url:location.href, result:{...parsed,...media,title:workStatsById.get(expected)?.title || document.title}};
      })().then(sendResponse, () => sendResponse({ok:false}));
      return true;
    }
    if (message?.type === 'GET_PAGE_DATE') {
      const res = extractForCurrentUrl() || currentResult();
      const targetId = res?.targetId || FBIGParser.extractTargetId(location.href);
      const cachedMedia = targetId ? mediaCache.get(String(targetId)) : null;
      const enriched = res
        ? {
            ...res,
            mediaType: cachedMedia?.mediaType || res.mediaType || 'video',
            videoUrl: res.videoUrl || cachedMedia?.videoUrl || null,
            imageUrls: res.imageUrls || cachedMedia?.imageUrls || null,
            stats: { ...numbersOf(res), caption: workStatsById.get(String(targetId))?.caption || captionOf(res) }
          }
        : null;
      const activeWorkId = FBIGParser.detectPlatform(location.href) === 'tiktok' ? detectActiveTikTokContext()?.id : null;
      sendResponse({ ok: Boolean(enriched), result: enriched, url: location.href, activeWorkId });
      return false;
    }

    if (message?.type === 'TRIGGER_TAB_DOWNLOAD') {
      (async () => {
        const res = extractForCurrentUrl() || currentResult();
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
