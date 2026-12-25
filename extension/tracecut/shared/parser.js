(() => {
  'use strict';

  const MIN_VALID_UNIX = 1072915200; // 2004-01-01
  const MAX_VALID_UNIX = 2051222400; // 2035-01-01

  function isValidUnixSeconds(sec) {
    return Number.isFinite(sec) && sec >= MIN_VALID_UNIX && sec <= MAX_VALID_UNIX;
  }

  function extractFirstUrl(raw) {
    if (!raw || typeof raw !== 'string') return null;
    raw = raw.replace(/\\([:.])/g, '$1');
    const m = raw.match(/https?:\/\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+/i);
    if (m && m[0]) {
      return m[0].replace(/[.,;!?)\]'"，。！？）】》]+$/, '');
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const bare = trimmed.match(/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\/\S*/);
    return bare ? `https://${bare[0]}` : null;
  }

  function detectPlatform(url) {
    if (!url || typeof url !== 'string') return null;
    try {
      const host = new URL(url).hostname.toLowerCase();
      if (host === 'fb.watch' || host.endsWith('.fb.watch') || (host === 'facebook.com' || host.endsWith('.facebook.com'))) {
        return 'facebook';
      }
      if ((host === 'instagram.com' || host.endsWith('.instagram.com'))) {
        return 'instagram';
      }
      if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
        return 'tiktok';
      }
      if (
        host === 'x.com' ||
        host.endsWith('.x.com') ||
        host === 'twitter.com' ||
        host.endsWith('.twitter.com') ||
        host === 't.co'
      ) {
        return 'x';
      }
      if (
        host === 'douyin.com' ||
        host.endsWith('.douyin.com') ||
        host === 'iesdouyin.com' ||
        host.endsWith('.iesdouyin.com')
      ) {
        return 'douyin';
      }
      if (
        host === 'kuaishou.com' ||
        host.endsWith('.kuaishou.com') ||
        (host === 'chenzhongtech.com' || host.endsWith('.chenzhongtech.com'))
      ) {
        return 'kuaishou';
      }
      if (
        host === 'xiaohongshu.com' ||
        host.endsWith('.xiaohongshu.com') ||
        host === 'xhslink.cn' || host === 'xhslink.com' ||
        host.endsWith('.xhslink.com') || host.endsWith('.xhslink.cn')
      ) {
        return 'xiaohongshu';
      }
    } catch {
      return null;
    }
    return null;
  }

  // Only account routes belong in the profile browser. Work permalinks use single lookup.
  function profileKey(raw) {
    const platform = detectPlatform(raw);
    if (!platform) return null;
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        extractTargetId(raw) || ['story_fbid', 'fbid'].some(key => url.searchParams.has(key))) return null;
    const routes = {
      douyin: /^\/(?:share\/)?user\/([\w-]+)\/?$/,
      kuaishou: /^\/profile\/([\w-]+)\/?$/,
      xiaohongshu: /^\/user\/profile\/([\da-f]{24})\/?$/i,
      instagram: /^\/([\w.]+)(?:\/reels|\/tagged)?\/?$/,
      facebook: /^\/([\w.-]+)(?:\/videos|\/reels|\/posts|\/photos)?\/?$/,
      tiktok: /^\/@([\w.-]+)\/?$/,
      x: /^\/(\w{1,15})(?:\/media)?\/?$/
    };
    if (platform === 'facebook' && url.pathname === '/profile.php') {
      const id = url.searchParams.get('id');
      return /^\d+$/.test(id || '') ? 'facebook/' + id : null;
    }
    if (platform === 'facebook') {
      const people = /^\/people\/[^/]+\/(\d+)\/?$/.exec(url.pathname);
      if (people) return 'facebook/' + people[1];
    }
    const account = routes[platform]?.exec(url.pathname)?.[1];
    if (!account || /^(?:i|home|explore|search|login|logout|accounts|direct|reels?|reel|watch|photos|groups|pages|marketplace|gaming|events|share|settings|notifications|messages|compose|intent|stories|p|tv|help|about|signup|privacy|friends|memories|saved|bookmarks|hashtag|jobs|profile\.php)$/i.test(account)) return null;
    return platform + '/' + (['instagram','x','facebook','tiktok'].includes(platform) ? account.toLowerCase() : account);
  }

  function extractTargetId(url) {
    if (!url) return null;
    try {
      const u = new URL(url);
      const modalId = u.searchParams.get('modal_id');
      if (modalId && /^\d{15,22}$/.test(modalId)) return modalId;

      const photoId = u.searchParams.get('photoId');
      if (photoId && /^[A-Za-z0-9_-]{8,32}$/.test(photoId)) return photoId;

      const vParam = u.searchParams.get('v');
      if (vParam && /^\d{6,}$/.test(vParam)) return vParam;

      if (u.hostname === 'facebook.com' || u.hostname.endsWith('.facebook.com')) {
        const postId = u.searchParams.get('story_fbid') || u.searchParams.get('fbid') ||
          u.pathname.match(/\/(?:posts|permalink)\/(?:[^/]+\/)?(pfbid[\da-z]+)/i)?.[1] ||
          // Page links may carry a readable title before the numeric ID.
          u.pathname.match(/\/(?:videos|posts)\/[^/]+\/(\d{6,})\/?$/)?.[1];
        if (postId && /^(?:\d{6,}|pfbid[\da-z]+)$/i.test(postId)) return postId;
      }
      const fbMatch = u.pathname.match(/\/(?:reel|videos|posts|permalink)\/(\d{6,})/);
      if (fbMatch) return fbMatch[1];

      // "/reels/audio/<number>/" is a sound, not a work.
      const igMatch = u.pathname.match(/\/(?:reel|reels|p|tv)\/(?!audio(?:\/|$))([A-Za-z0-9_-]{5,})/);
      if (igMatch) return igMatch[1];

      const tkDyMatch = u.pathname.match(/\/(?:video|photo|note|slides)\/(\d{15,22})/);
      if (tkDyMatch) return tkDyMatch[1];

      const xMatch = u.pathname.match(/\/status\/(\d{10,22})/);
      if (xMatch) return xMatch[1];

      const xhsProfileMatch = u.pathname.match(/\/user\/profile\/[0-9a-f]{24}\/([0-9a-f]{24})/i);
      if (xhsProfileMatch) return xhsProfileMatch[1];

      const xhsMatch = u.pathname.match(/\/(?:explore|discovery\/item)\/([0-9a-f]{24})/i);
      if (xhsMatch) return xhsMatch[1];

      const ksMatch = u.pathname.match(/\/(?:short-video|video|photo)\/([A-Za-z0-9_-]{8,32})/);
      if (ksMatch) return ksMatch[1];
    } catch {
      return null;
    }
    return null;
  }

  function extractXhsObjectIdUnix(id) {
    if (!id || !/^[0-9a-f]{24}$/i.test(id)) return null;
    const sec = parseInt(id.slice(0, 8), 16);
    if (Number.isFinite(sec) && sec >= 1356998400 && sec <= MAX_VALID_UNIX) {
      return sec;
    }
    return null;
  }

  function extractTikTokSnowflakeUnix(id) {
    if (!id || !/^\d{18,21}$/.test(id)) return null;
    try {
      const sec = Number(BigInt(id) >> 32n);
      // TikTok launched in 2016 (1451606400)
      if (sec >= 1451606400 && sec <= MAX_VALID_UNIX) {
        return sec;
      }
    } catch {
      return null;
    }
    return null;
  }

  function extractTwitterSnowflakeUnix(id) {
    if (!id || !/^\d{15,21}$/.test(id)) return null;
    try {
      const big = BigInt(id);
      if (big < 300000000000000n) return null;
      const ms = Number((big >> 22n) + 1288834974657n);
      const sec = Math.floor(ms / 1000);
      if (sec >= 1288834974 && sec <= MAX_VALID_UNIX) {
        return sec;
      }
    } catch {
      return null;
    }
    return null;
  }

  function isVideoOrPostUrl(url) {
    if (!url) return false;
    try {
      const u = new URL(url);
      const p = u.pathname;
      if (u.hostname.endsWith('fb.watch')) return true;
      if (u.hostname.endsWith('facebook.com')) {
        return (
          /\/(reel|reels|watch|videos|share\/[vr]|posts)\b/.test(p) ||
          (/^\/(?:photo(?:\.php)?|permalink(?:\.php)?|story\.php)\/?$/.test(p) && Boolean(extractTargetId(url))) ||
          u.searchParams.has('v')
        );
      }
      if (u.hostname.endsWith('instagram.com')) {
        return /\/(reel|reels|p|tv)\//.test(p);
      }
      if (u.hostname === 'tiktok.com' || u.hostname.endsWith('.tiktok.com')) {
        return (
          /\/(video|photo)\/\d+/.test(p) ||
          p === '/' ||
          p.startsWith('/foryou') ||
          p.startsWith('/following') ||
          p.startsWith('/@')
        );
      }
      if (
        u.hostname === 'x.com' ||
        u.hostname.endsWith('.x.com') ||
        u.hostname === 'twitter.com' ||
        u.hostname.endsWith('.twitter.com')
      ) {
        return /\/status\/\d+/.test(p);
      }
      if (
        u.hostname === 'douyin.com' ||
        u.hostname.endsWith('.douyin.com') ||
        u.hostname === 'iesdouyin.com' ||
        u.hostname.endsWith('.iesdouyin.com')
      ) {
        return (
          /\/(video|note|slides)\/\d+/.test(p) ||
          u.searchParams.has('modal_id') ||
          p === '/' ||
          p.startsWith('/discover') ||
          p.startsWith('/follow') ||
          p.startsWith('/user/')
        );
      }
      if (u.hostname === 'kuaishou.com' || u.hostname.endsWith('.kuaishou.com')) {
        return (
          /\/(short-video|video|photo)\//.test(p) ||
          u.searchParams.has('photoId') ||
          p === '/' ||
          p.startsWith('/brilliant') ||
          p.startsWith('/profile/')
        );
      }
      if (u.hostname === 'xiaohongshu.com' || u.hostname.endsWith('.xiaohongshu.com')) {
        return (
          /\/(explore|discovery\/item)\/[0-9a-f]{24}/i.test(p) ||
          /\/user\/profile\/[0-9a-f]{24}\/[0-9a-f]{24}/i.test(p)
        );
      }
    } catch {
      return false;
    }
    return false;
  }

  function canonicalizePostUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
    try {
      const u = new URL(rawUrl);
      if (
        (u.hostname === 'douyin.com' || u.hostname.endsWith('.douyin.com')) &&
        u.searchParams.has('modal_id')
      ) {
        const mid = u.searchParams.get('modal_id');
        if (/^\d{15,22}$/.test(mid)) {
          return `https://www.douyin.com/video/${mid}`;
        }
      }
      const keepParams = ['v', 'story_fbid', 'fbid', 'id', 'modal_id', 'photoId'];
      const nextParams = new URLSearchParams();
      for (const k of keepParams) {
        if (u.searchParams.has(k)) {
          nextParams.set(k, u.searchParams.get(k));
        }
      }
      const qs = nextParams.toString();
      const cleanPath = u.pathname.replace(/\/+$/, '') || '/';
      return `${u.origin}${cleanPath}${qs ? `?${qs}` : ''}`;
    } catch {
      return rawUrl;
    }
  }

  // TikTok and Xiaohongshu use several link shapes for one work, so only the ID identifies it.
  function workKey(rawUrl) {
    const platform = detectPlatform(rawUrl);
    const id = ['tiktok', 'xiaohongshu'].includes(platform) && extractTargetId(rawUrl);
    return id ? platform + '/' + id : canonicalizePostUrl(rawUrl);
  }

  // The link to keep. Xiaohongshu refuses to open a note without its share token.
  function savedUrl(rawUrl) {
    const clean = canonicalizePostUrl(rawUrl);
    if (detectPlatform(rawUrl) !== 'xiaohongshu') return clean;
    const from = new URL(rawUrl).searchParams;
    const url = new URL(clean);
    for (const key of ['xsec_token', 'xsec_source']) if (from.get(key)) url.searchParams.set(key, from.get(key));
    return url.href;
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function formatRelativeTime(date) {
    const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
    if (diffSec < 0) return '刚刚';
    if (diffSec < 60) return `${diffSec} 秒前`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin} 分钟前`;
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return `${diffHour} 小时前`;
    const diffDay = Math.floor(diffHour / 24);
    if (diffDay < 30) return `${diffDay} 天前`;
    const diffMonth = Math.floor(diffDay / 30);
    if (diffMonth < 12) return `${diffMonth} 个月前`;
    const diffYear = Math.max(1, Math.floor(diffDay / 365));
    return `${diffYear} 年前`;
  }

  function formatDateResult(unixSeconds, source, extra = {}) {
    if (!isValidUnixSeconds(unixSeconds)) return null;
    const date = new Date(unixSeconds * 1000);
    const y = date.getFullYear();
    const m = pad2(date.getMonth() + 1);
    const d = pad2(date.getDate());
    const hh = pad2(date.getHours());
    const mm = pad2(date.getMinutes());
    const ss = pad2(date.getSeconds());

    return {
      unix: Math.floor(unixSeconds),
      iso: date.toISOString(),
      ymd: `${y}${m}${d}`,
      dateStr: `${y}-${m}-${d}`,
      dateTimeStr: `${y}-${m}-${d} ${hh}:${mm}:${ss}`,
      relative: formatRelativeTime(date),
      source,
      ...extra
    };
  }

  function parseIsoToUnix(isoStr) {
    if (!isoStr || typeof isoStr !== 'string') return null;
    const ms = Date.parse(isoStr.trim());
    if (!Number.isFinite(ms)) return null;
    const sec = Math.floor(ms / 1000);
    return isValidUnixSeconds(sec) ? sec : null;
  }

  function findMatchNearId(text, targetId, regexList) {
    if (!targetId || !text) return null;
    let searchFrom = 0;
    while (searchFrom < text.length) {
      const idx = text.indexOf(targetId, searchFrom);
      if (idx === -1) break;
      const start = Math.max(0, idx - 2500);
      const end = Math.min(text.length, idx + targetId.length + 2500);
      const windowText = text.slice(start, end);
      for (const { pattern, source, type } of regexList) {
        const m = windowText.match(pattern);
        if (m && m[1]) {
          const unix =
            type === 'iso'
              ? parseIsoToUnix(m[1])
              : type === 'unix_ms'
                ? Math.floor(Number(m[1]) / 1000)
                : Number(m[1]);
          if (isValidUnixSeconds(unix)) {
            return formatDateResult(unix, `${source} (ID匹配)`);
          }
        }
      }
      searchFrom = idx + targetId.length;
    }
    return null;
  }

  const FB_PATTERNS = [
    { pattern: /\\?"publish_time\\?"\s*:\s*(\d{10})\b/, source: 'publish_time', type: 'unix' },
    { pattern: /\\?"creation_time\\?"\s*:\s*(\d{10})\b/, source: 'creation_time', type: 'unix' },
    { pattern: /\\?"created_time\\?"\s*:\s*(\d{10})\b/, source: 'created_time', type: 'unix' },
    { pattern: /\\?"uploadDate\\?"\s*:\s*\\?"([^"\\]+)\\?"/, source: 'uploadDate', type: 'iso' },
    { pattern: /\\?"datePublished\\?"\s*:\s*\\?"([^"\\]+)\\?"/, source: 'datePublished', type: 'iso' },
    { pattern: /data-utime=["'](\d{10})["']/, source: 'data-utime', type: 'unix' }
  ];

  const IG_PATTERNS = [
    { pattern: /\\?"taken_at\\?"\s*:\s*(\d{10})\b/, source: 'taken_at', type: 'unix' },
    { pattern: /\\?"taken_at_timestamp\\?"\s*:\s*(\d{10})\b/, source: 'taken_at_timestamp', type: 'unix' },
    { pattern: /\\?"uploadDate\\?"\s*:\s*\\?"([^"\\]+)\\?"/, source: 'uploadDate', type: 'iso' },
    { pattern: /\\?"dateCreated\\?"\s*:\s*\\?"([^"\\]+)\\?"/, source: 'dateCreated', type: 'iso' },
    { pattern: /<time[^>]+datetime=["']([^"']+)["']/, source: '<time>', type: 'iso' }
  ];

  const TK_PATTERNS = [
    { pattern: /\\?"createTime\\?"\s*:\s*\\?"?(\d{10})\\?"?\b/, source: 'createTime', type: 'unix' },
    { pattern: /\\?"create_time\\?"\s*:\s*\\?"?(\d{10})\\?"?\b/, source: 'create_time', type: 'unix' },
    { pattern: /\\?"uploadDate\\?"\s*:\s*\\?"([^"\\]+)\\?"/, source: 'uploadDate', type: 'iso' }
  ];

  const KS_PATTERNS = [
    { pattern: /\\?"timestamp\\?"\s*:\s*(\d{13})\b/, source: 'timestamp', type: 'unix_ms' },
    { pattern: /\\?"uploadDate\\?"\s*:\s*\\?"([^"\\]+)\\?"/, source: 'uploadDate', type: 'iso' }
  ];

  const XHS_PATTERNS = [
    { pattern: /\\?"time\\?"\s*:\s*(\d{13})\b/, source: 'note.time', type: 'unix_ms' },
    { pattern: /<meta[^>]+name=["']og:xhs:note_time["'][^>]+content=["']([^"']+)["']/i, source: 'meta标签', type: 'iso' }
  ];

  const X_PATTERNS = [
    { pattern: /\\?"created_at\\?"\s*:\s*\\?"([^"\\]+)\\?"/, source: 'created_at', type: 'iso' },
    { pattern: /<time[^>]+datetime=["']([^"']+)["']/, source: '<time>', type: 'iso' }
  ];

  const META_PATTERNS = [
    { pattern: /<meta[^>]+property=["'](?:article:published_time|video:release_date|og:updated_time)["'][^>]+content=["']([^"']+)["']/i, source: 'meta标签', type: 'iso' },
    { pattern: /<meta[^>]+content=["']([^"']+)["'][^>]+property=["'](?:article:published_time|video:release_date|og:updated_time)["']/i, source: 'meta标签', type: 'iso' }
  ];

  // Facebook can preload the next Reel before the address bar changes.
  function* facebookWorkDates(text) {
    const stack = parseJsonBlocksFromText(text);
    // Relay may deliver several JSON records in one response.
    if (!stack.length && typeof text === 'string' && /^\s*(?:for \(;;\);|[\[{])/.test(text)) {
      for (const line of text.split('\n')) {
        try { stack.push(JSON.parse(line.trim().replace(/^for \(;;\);/, ''))); }
        catch { /* Ignore incomplete records. */ }
      }
    }
    const videoDates = [];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      for (const value of Object.values(node)) if (value && typeof value === 'object') stack.push(value);
      if (node.__typename === 'Comment') continue;
      const story = node.__typename === 'Story' || node.short_form_video_context || (node.post_id && node.feedback);
      if (story && isValidUnixSeconds(Number(node.creation_time))) {
        const ids = new Set([node.post_id, node.video?.id, node.short_form_video_context?.video?.id]);
        for (const id of ids) if (id) yield [String(id), Number(node.creation_time)];
      }
      const storyStamp = Number(node.creation_story?.creation_time);
      if (node.id && isValidUnixSeconds(storyStamp)) yield [String(node.id), storyStamp];
      const videoStamp = Number(node.publish_time ?? node.creation_time);
      if (node.__typename === 'Video' && node.id && isValidUnixSeconds(videoStamp)) {
        videoDates.push([String(node.id), videoStamp]);
      }
    }
    // The video asset can be created seconds before its post is published.
    yield* videoDates;
  }

  // Profile cards need dates even when the response does not include a playable URL.
  function* instagramWorkDates(text) {
    const stack = parseJsonBlocksFromText(text);
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      for (const value of Object.values(node)) if (value && typeof value === 'object') stack.push(value);
      if (node.__typename === 'Comment') continue;
      let id = node.code || node.shortcode;
      let stamp = Number(node.taken_at ?? node.taken_at_timestamp);
      if (['SocialMediaPosting', 'ImageObject', 'VideoObject'].includes(node['@type']) &&
          detectPlatform(node.url) === 'instagram' && isVideoOrPostUrl(node.url)) {
        id = extractTargetId(node.url);
        stamp = parseIsoToUnix(node.datePublished) ?? parseIsoToUnix(node.uploadDate);
      }
      if (typeof id === 'string' && /^[\w-]{5,}$/.test(id) && isValidUnixSeconds(stamp)) yield [id, stamp];
    }
  }

  // Caption and cover, so that a panel can show which work it is about.
  function workLook(node) {
    const text = value => typeof value === 'string' && value.trim() ? value.replace(/\s+/g, ' ').trim().slice(0, 200) : null;
    const image = value => {
      const url = Array.isArray(value) ? value[0] : value;
      return typeof url === 'string' && /^(?:https?:)?\/\//.test(url) ? url.replace(/^(?:http:)?\/\//, 'https://') : null;
    };
    const card = node.note_card || node.noteCard || node;
    const picture = (card.imageList || card.image_list)?.[0] || card.cover;
    const media = node.legacy?.extended_entities?.media?.[0] || node.legacy?.entities?.media?.[0];
    const title = text(card.title) || text(card.displayTitle) || text(card.display_title) || text(node.desc) || text(card.desc) ||
      text(node.legacy?.full_text)?.replace(/\s*https:\/\/t\.co\/\w+$/, '') || text(node.caption?.text) || text(node.caption);
    const cover = image(node.video?.cover) || image(node.video?.cover?.url_list) || image(node.video?.coverUrlList) || image(node.coverUrl) ||
      image(picture?.urlDefault) || image(picture?.url_default) || image(media?.media_url_https) || image(node.display_uri) || image(node.image_versions2?.candidates?.[0]?.url);
    // The whole text with its line breaks, for copying; only when the short title leaves something out.
    const whole = [card.title || card.displayTitle || card.display_title, node.desc || card.desc || node.legacy?.full_text?.replace(/\s*https:\/\/t\.co\/\w+$/, '') || node.caption?.text || node.caption]
      .filter((value, index, all) => typeof value === 'string' && value.trim() && all.indexOf(value) === index).join('\n').trim();
    return { ...(title ? { title } : {}), ...(title && whole && whole !== title ? { caption: whole } : {}), ...(cover ? { cover } : {}) };
  }

  // Public profile details that arrive together with the works. Yields [author key, details, work ID or null].
  function* workAuthors(text, platform) {
    if (typeof text !== 'string' || !/[fF]ollower|followers_count|"fans"|"fan"/.test(text)) return;
    const words = (value, limit) => typeof value === 'string' && value.trim() ? value.trim().slice(0, limit) : undefined;
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value :
      typeof value === 'string' && /^\d+$|^\d{1,3}(?:,\d{3})+$/.test(value) ? Number(value.replaceAll(',', '')) : typeof value === 'string' && /^\d+(?:\.\d+)?\s*[万亿萬億wWkKmM]\+?$/.test(value) ? value : undefined;
    const link = value => { try { const url = new URL(value); return /^https?:$/.test(url.protocol) ? url.href : undefined; } catch { return undefined; } };
    const joined = value => {
      const time = typeof value === 'string' && !/^\d+$/.test(value) ? Date.parse(value) / 1000 : Number(value);
      return isValidUnixSeconds(time) ? Math.floor(time) : undefined;
    };
    const readers = {
      x(node) {
        const owner = node.legacy && node.core?.user_results?.result;
        if (owner) {
          const found = readers.x(owner);
          return found && [found[0], found[1], node.rest_id];
        }
        const user = node.legacy;
        const handle = node.core?.screen_name || user?.screen_name;
        if (!handle || user?.followers_count == null) return null;
        return [handle.toLowerCase(), { name: words(node.core?.name || user.name, 80), handle: '@' + handle, followers: count(user.followers_count), following: count(user.friends_count),
          joined: joined(node.core?.created_at || user.created_at), bio: words(user.description || node.profile_bio?.description, 600),
          place: words(node.location?.location || user.location, 80), link: link(user.entities?.url?.urls?.[0]?.expanded_url || user.url) }];
      },
      tiktok(node) {
        const user = node.authorStats ? node.author : node.stats?.followerCount != null ? node.user : null;
        const stats = node.authorStatsV2 || node.authorStats || node.stats;
        if (!user?.uniqueId || stats?.followerCount == null) return null;
        return [user.uniqueId.toLowerCase(), { name: words(user.nickname, 80), handle: '@' + user.uniqueId, followers: count(stats.followerCount), following: count(stats.followingCount),
          likes: count(stats.heartCount ?? stats.heart), works: count(stats.videoCount), joined: joined(user.createTime), bio: words(user.signature, 600), link: link(user.bioLink?.link) },
        node.authorStats ? node.id : null];
      },
      douyin(node) {
        const user = node.author || node.authorInfo || (node.sec_uid || node.secUid ? node : null);
        // Works in a feed carry 0 where Douyin leaves a number out; only a number above 0 says something.
        const known = (...values) => values.map(count).find(value => value);
        const followers = known(user?.follower_count, user?.followerCount, user?.mplatform_followers_count);
        const key = user?.sec_uid || user?.secUid;
        if (!key || !user.nickname) return null;
        return [key, { name: words(user.nickname, 80), handle: words(user.unique_id || user.uniqueId, 40), followers, following: known(user.following_count, user.followingCount),
          likes: known(user.total_favorited, user.totalFavorited), works: known(user.aweme_count, user.awemeCount), bio: words(user.signature || user.desc, 600),
          place: words((user.ip_location || user.ipLocation)?.replace(/^IP属地[：:]\s*/, ''), 40) }, node.aweme_id || node.awemeId];
      },
      instagram(node) {
        const followers = count(node.follower_count ?? node.edge_followed_by?.count);
        if (typeof node.username !== 'string' || followers == null) return null;
        return [node.username.toLowerCase(), { name: words(node.full_name, 80), handle: '@' + node.username, followers, following: count(node.following_count ?? node.edge_follow?.count),
          works: count(node.media_count ?? node.edge_owner_to_timeline_media?.count), bio: words(node.biography, 600), link: link(node.external_url) }];
      },
      kuaishou(node) {
        const user = node.profile;
        if (!user?.user_id || node.ownerCount?.fan == null) return null;
        return [String(user.user_id), { name: words(user.user_name, 80), followers: count(node.ownerCount.fan), following: count(node.ownerCount.follow), works: count(node.ownerCount.photo_public), bio: words(user.user_text, 600) }];
      },
      xiaohongshu(node) {
        const user = node.basicInfo || node.basic_info;
        const total = type => count(node.interactions?.find?.(item => item?.type === type)?.count);
        const key = user?.redId || user?.red_id;
        if (!key || total('fans') == null) return null;
        return [user.nickname, { name: words(user.nickname, 80), handle: String(key), followers: total('fans'), following: total('follows'), likes: total('interaction'),
          bio: words(user.desc, 600), place: words(user.ipLocation || user.ip_location, 40) }];
      }
    };
    const read = readers[platform];
    if (!read) return;
    const stack = parseJsonBlocksFromText(text);
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      for (const value of Object.values(node)) if (value && typeof value === 'object') stack.push(value);
      const found = read(node);
      if (found) yield [found[0], Object.fromEntries(Object.entries(found[1]).filter(([, value]) => value !== undefined)), found[2] ? String(found[2]) : null];
    }
  }

  // Counts the platform itself sends with each work. Sites shorten some of them ("1.2万"); keep those as text.
  function* workStats(text, platform) {
    if (typeof text !== 'string' || !/(?:[pP]lay|[vV]iew|[dD]igg|[lL]iked?|favorite)_?[cC]ount|"views"/.test(text)) return;
    const count = (...values) => {
      for (const value of values) {
        if (typeof value === 'string' && /^\d+$/.test(value) || Number.isSafeInteger(value) && value >= 0) return Number(value);
        if (typeof value === 'string' && /^\d+(?:\.\d+)?\s*[万亿萬億wWkKmM]\+?$/.test(value.trim())) return value.trim();
      }
      return null;
    };
    const readers = {
      tiktok: node => node.stats || node.statsV2 ? [node.id, node.statsV2 || node.stats, s => [count(s.playCount), count(s.diggCount), count(s.commentCount)]] : null,
      // Douyin reports 0 plays to web pages; that means "not provided".
      douyin: node => node.statistics || node.stats ? [node.aweme_id || node.awemeId, node.statistics || node.stats,
        s => [count(s.play_count, s.playCount) || null, count(s.digg_count, s.diggCount), count(s.comment_count, s.commentCount)]] : null,
      kuaishou: node => node.viewCount != null || node.realLikeCount != null ? [node.id || node.photoId, node,
        s => [count(s.viewCount), count(s.realLikeCount, s.likeCount), count(s.commentCount)]] : null,
      xiaohongshu: node => {
        const info = node.interactInfo || node.interact_info || node.note_card?.interact_info || node.noteCard?.interactInfo;
        return info ? [node.noteId || node.note_id || node.id, info, s => [null, count(s.likedCount, s.liked_count), count(s.commentCount, s.comment_count)]] : null;
      },
      x: node => node.legacy && node.rest_id ? [node.rest_id, node, s => [count(s.views?.count), count(s.legacy.favorite_count), count(s.legacy.reply_count)]] : null,
      instagram: node => node.like_count != null ? [node.code || node.shortcode, node, s => [null, node.like_and_view_counts_disabled ? null : count(s.like_count), count(s.comment_count)]] : null
    };
    const read = readers[platform];
    if (!read) return;
    const stack = parseJsonBlocksFromText(text);
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      for (const value of Object.values(node)) if (value && typeof value === 'object') stack.push(value);
      const found = read(node);
      if (!found || !/^[\w-]{5,32}$/.test(String(found[0] ?? ''))) continue;
      const [plays, likes, comments] = found[2](found[1]);
      if (plays != null || likes != null || comments != null) yield [String(found[0]), { plays, likes, comments, ...workLook(node) }];
    }
  }

  // An Instagram shortcode is the media ID in base 64, and the ID starts with its creation time.
  // That is when the media was uploaded: usually minutes before publishing, sometimes a day or more.
  function extractInstagramIdUnix(code) {
    if (typeof code !== 'string' || !/^[\w-]{11,}$/.test(code)) return null;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let id = 0n;
    for (const char of code.slice(0, 11)) id = id * 64n + BigInt(alphabet.indexOf(char));
    const seconds = Math.floor((Number(id >> 23n) + 1314220021721) / 1000);
    return seconds > 1314220021 && seconds <= Date.now() / 1000 ? seconds : null;
  }

  // "2,872 万位粉丝", "28.7M followers", "28,7 Mio. Follower" -> a number.
  function readAmount(text) {
    const found = /(\d[\d.,\s’']*)\s*(千|천|万|萬|만|亿|億|억|K\b|M\b|B\b|mil\b|mille\b|Tsd|Mio|Mill|millones|millions?|Mrd)?/i.exec(typeof text === 'string' ? text : '');
    if (!found) return null;
    const digits = found[1].trim().replace(/[\s’']/g, '').replace(/[.,](?=\d{3}(?:\D|$))/g, '').replace(',', '.');
    const unit = (found[2] || '').toLowerCase();
    const scale = /^(?:千|천|k|mil|mille|tsd)$/.test(unit) ? 1e3 : /^[万萬만]$/.test(unit) ? 1e4 : /^(?:m|mio|mill|millones|millions?)$/.test(unit) ? 1e6 : /^[亿億억]$/.test(unit) ? 1e8 : /^(?:b|mrd)$/.test(unit) ? 1e9 : 1;
    const value = Math.round(Number(digits) * scale);
    return Number.isSafeInteger(value) ? value : null;
  }

  // What a public Facebook page's "Videos" tab says about its owner and their latest videos.
  function facebookPage(html) {
    const decode = text => text.replace(/&#x([\da-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16))).replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
      .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const meta = name => decode(new RegExp(`<meta property="${name}" content="([^"]*)"`).exec(html)?.[1] || '').trim();
    const info = {};
    const latest = [];
    const all = [];
    const stack = parseJsonBlocksFromText(html);
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      for (const value of Object.values(node)) if (value && typeof value === 'object') stack.push(value);
      for (const item of Array.isArray(node.profile_social_context?.content) ? node.profile_social_context.content : []) {
        const kind = /\/(followers|following)\/?(?:[?#]|$)|[?&]sk=(followers|following)\b/.exec(item?.uri || '');
        const amount = kind && readAmount(item.text?.text);
        if (amount != null) info[kind[1] || kind[2]] = amount;
      }
      if (Array.isArray(node.latest_videos?.edges)) latest.push(...node.latest_videos.edges.map(edge => edge?.node));
      if (node.play_count != null && node.publish_time) all.push(node);
    }
    if (info.followers == null) return null;
    // The page shows the number shortened; its description has all digits.
    const about = /(\d[\d.,\s]*)[^\d·]{1,40}·\s*[\d.,\s]+[^.。]{1,60}[.。]\s*([\s\S]*)$/.exec(meta('og:description'));
    const exact = about && Number(about[1].replace(/\D/g, ''));
    if (exact && Math.abs(exact - info.followers) <= info.followers * 0.06) info.followers = exact;
    if (about?.[2]) info.bio = about[2].slice(0, 600);
    const name = meta('og:title').replace(/\s*\|\s*Facebook$/, '');
    if (name) info.name = name.slice(0, 80);
    const works = new Map();
    for (const node of latest.some(node => node?.play_count != null) ? latest : all) {
      if (!node || !/^\d+$/.test(String(node.id)) || !Number.isSafeInteger(node.play_count) || !isValidUnixSeconds(node.publish_time)) continue;
      const likes = node.feedback?.reaction_count?.count;
      works.set(String(node.id), { id: String(node.id), plays: node.play_count, unix: node.publish_time, ...(Number.isSafeInteger(likes) ? { likes } : {}) });
    }
    return { info, works: [...works.values()].sort((a, b) => b.unix - a.unix) };
  }

  // Where a Xiaohongshu note keeps its video: one list per codec, the uploaded original, or some other address inside.
  // common: only the formats that every player knows.
  function xiaohongshuVideo(note, common = false) {
    const video = note?.video;
    if (!video || typeof video !== 'object') return null;
    const onSite = (raw) => { try { const url = new URL(raw); return /(?:^|\.)xhscdn\.com$/.test(url.hostname) ? url.href.replace(/^http:/, 'https:') : null; } catch { return null; } };
    const stream = video.media?.stream || video.stream || {};
    for (const codec of common ? ['h265', 'h264'] : [...new Set(['h265', 'h264', 'av1', 'h266', ...Object.keys(stream)])]) {
      for (const item of Array.isArray(stream[codec]) ? stream[codec] : []) {
        for (const raw of [item?.masterUrl, item?.master_url, ...[item?.backupUrls, item?.backup_urls].flat()]) if (onSite(raw)) return onSite(raw);
      }
    }
    if (common) return null;
    const key = video.consumer?.originVideoKey || video.consumer?.origin_video_key || video.originVideoKey || video.origin_video_key;
    if (typeof key === 'string' && /^[\w./-]+$/.test(key)) return 'https://sns-video-bd.xhscdn.com/' + key.replace(/^\/+/, '');
    const stack = [video];
    while (stack.length) {
      for (const value of Object.values(stack.pop())) {
        if (value && typeof value === 'object') stack.push(value);
        else if (typeof value === 'string' && /\.mp4(?:\?|$)|\/stream\//.test(value) && onSite(value)) return onSite(value);
      }
    }
    return null;
  }

  // The numeric media ID behind a shortcode, as Instagram's own web requests use it.
  function instagramMediaId(code) {
    if (typeof code !== 'string' || !/^[\w-]{11}$/.test(code)) return null;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let id = 0n;
    for (const char of code) id = id * 64n + BigInt(alphabet.indexOf(char));
    return String(id);
  }

  // Account numbers that come along with Instagram's works: [username, number].
  function* instagramUserIds(text) {
    if (typeof text !== 'string' || !text.includes('"pk"')) return;
    const stack = parseJsonBlocksFromText(text);
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      for (const value of Object.values(node)) if (value && typeof value === 'object') stack.push(value);
      if (typeof node.username === 'string' && /^[\w.]+$/.test(node.username) && /^\d+$/.test(String(node.pk ?? ''))) yield [node.username.toLowerCase(), String(node.pk)];
    }
  }

  // Which Instagram works are videos, and who posted them. Photos never have a play count.
  function* instagramVideos(text) {
    const stack = parseJsonBlocksFromText(text);
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      for (const value of Object.values(node)) if (value && typeof value === 'object') stack.push(value);
      const id = node.code || node.shortcode;
      if (typeof id !== 'string' || !/^[\w-]{5,}$/.test(id) || !(node.media_type === 2 || node.is_video === true)) continue;
      const author = node.user?.username || node.owner?.username;
      yield [id, typeof author === 'string' && /^[\w.]+$/.test(author) ? author.toLowerCase() : ''];
    }
  }

  function metaWorkDate(text, platform, targetId) {
    if (!targetId) return null;
    if (platform === 'facebook') {
      for (const [id, stamp] of facebookWorkDates(text)) {
        if (id === targetId) return formatDateResult(stamp, '作品发布时间 (ID匹配)');
      }
      return null;
    }
    const stack = parseJsonBlocksFromText(text);
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      let stamp;
      if (platform === 'instagram' && (node.code === targetId || node.shortcode === targetId)) {
        stamp = node.taken_at ?? node.taken_at_timestamp;
      }
      if (platform === 'instagram' && ['SocialMediaPosting', 'ImageObject', 'VideoObject'].includes(node['@type'])) {
        const workUrl = node.url;
        if (typeof workUrl === 'string' && detectPlatform(workUrl) === platform &&
            isVideoOrPostUrl(workUrl) && extractTargetId(workUrl) === targetId) {
          stamp ??= parseIsoToUnix(node.datePublished) ?? parseIsoToUnix(node.uploadDate);
        }
      }
      if (isValidUnixSeconds(Number(stamp))) return formatDateResult(Number(stamp), '作品发布时间 (ID匹配)');
      for (const value of Object.values(node)) if (value && typeof value === 'object') stack.push(value);
    }
    return null;
  }

  // Short decimal affixes from Unicode CLDR 49 (cldr-numbers-full).
  // Keep separate prefix and suffix sets because the unit may precede the number.
  /*
   * Copyright © 2001–2026 Unicode, Inc.
   *
   * NOTICE TO USER: Carefully read the following legal agreement. BY
   * DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
   * SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
   * TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
   * DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.
   *
   * Permission is hereby granted, free of charge, to any person obtaining a
   * copy of data files and any associated documentation (the "Data Files") or
   * software and any associated documentation (the "Software") to deal in the
   * Data Files or Software without restriction, including without limitation
   * the rights to use, copy, modify, merge, publish, distribute, and/or sell
   * copies of the Data Files or Software, and to permit persons to whom the
   * Data Files or Software are furnished to do so, provided that either (a)
   * this copyright and permission notice appear with all copies of the Data
   * Files or Software, or (b) this copyright and permission notice appear in
   * associated Documentation.
   *
   * THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
   * KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
   * MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
   * THIRD PARTY RIGHTS.
   *
   * IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
   * BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
   * OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
   * WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
   * ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
   * FILES OR SOFTWARE.
   *
   * Except as contained in this notice, the name of a copyright holder shall
   * not be used in advertising or otherwise to promote the sale, use or other
   * dealings in these Data Files or Software without prior written
   * authorization of the copyright holder.
   *
   * SPDX-License-Identifier: Unicode-3.0
   */
  const COMPACT_COUNT_SUFFIXES = new Set(`
    a;b;bi;bil.;bilj.;bill.;bio;bio.;biu.;bió.;bln;bln.;bn;bn.;cr;d;dsd.;dt;e;g;h;hilj.;hoz;
    hoz.nikh.;j;jt;k;kcr;km;ko;kr;l;lak;lcr;m;m.;m.m.;ma.;md;mi;mia;mia.;mijë;mil;mil m;mil.;mila;
    milj.;mill.;ming;mio;mio.;miu;miu.;mió;mió.;mjd.;mld;mld.;mlg;mljrd.;mln;mln.;mlr.;mlrd;mlrd.;
    mm;mn;mr;mrd;mrd.;mìg;müň;n;nikh;nt;obz;p;rb;t;t biu.;t.;tiri;tis.;tn;tr;tri;tril.;trilj.;trln;
    trln.;tsd;tsg.;tuh;tys.;tús.;tūkst.;y;è;þ.;δισ.;εκ.;τρισ.;χιλ.;бил;бил.;и.наяд;илј.;их наяд;м;
    м.;мең;ми.;мил;мил.;милј.;минг;миң;млд;млн;млн.;млрд;млрд.;мың;мян;мј.;мөл;пин;сая;т.бум;тис.;
    трлн;трлн.;тыс.;тыһ.;тэрбум;хил.;хиљ;хиљ.;эзар;ҳзр.;հզր;մլն;մլրդ;տրլն;آلاف;ألف;ارب;بلين;ترلن;
    ترليون;تريلليون;تریلیون;زره;لاکھ;ملرد;ملن;مليار;ملين;مليون;مىليارد;مىليون;مىڭ;ميلليارد;ميلليون;
    میلیارد;میلیون;میلیونه;هزار;ٹریلین;ٽرلين;کروڑ;کھرب;ہزار;अब्ज;अरब;अ॰;एम;करोड;के;कोटी;क॰;खरब;खर्व;
    ख॰;ति;निख;नील;पद्म;बि;लख;लाख;शंख;ह;हज;हज.निख.;हज़ार;हजार;কো;নিঃ;নিযুত;লা;লা.কো.;লাখ;শঃ কঃ;
    শঃ কোঃ;শঃ পঃ;শঃকোঃ;শঃপঃ;শত কো;হা;হাজাৰ;ਅਰਬ;ਕਰੋੜ;ਖਰਬ;ਨੀਲ;ਲੱਖ;ਹਜ਼ਾਰ;અબજ;કરોડ;જલધિ;નિખર્વ;મહાપદ્મ;
    લાખ;શંકુ;હજાર;ଟ୍ରି;ନି;ବି;ହ;ట్రి;బి;మి;వే;ಟ್ರಿ;ಬಿ;ಮಿ;ಸಾ;ຕື້;ພັນ;ພັນຕື້;ລລ;ລ້ານ;ລ້ານລ້ານ;ကုဋေ;
    ကောဋိ;ဋေ;ထောင်;သန်း;သိန်း;သောင်း;ათ.;მლნ.;მლრ.;მლრდ.;ტრლ.;ሚ;ሺ;ሽ;ቢ;ት;ទ្រីលាន;ប៊ីលាន;ពាន់;លាន;万;
    万亿;京;亿;億;兆;千;萬;만;억;조;천;𞤣;𞤣𞤶;𞤵;𞤼;
  `.split(';').map(value => value.trim()).filter(Boolean));
  const COMPACT_COUNT_PREFIXES = new Set(`
    akl;akr;b;bkl;elfu;gkl;kt;m;t;ŋkl;ŋkr;ɩkt;ට්‍රි;ද;බි;මි;
  `.split(';').map(value => value.trim()).filter(Boolean));
  const COMPACT_COUNT_AFFIX_PAIRS = new Set(`
    ဋေ|ထ;ဋေ|သ;ဋေ|သန်း;ဋေ|သိန်း;
  `.split(';').map(value => value.trim()).filter(Boolean));

  function isLocalizedPlayCount(value) {
    const normalized = value.normalize('NFC').replace(/\p{Bidi_Control}/gu, '')
      .replace(/\s+/gu, ' ').trim().toLowerCase();
    const hanDigits = '〇一二三四五六七八九';
    const number = /[\p{Nd}〇一二三四五六七八九]+(?:[.,٫٬،⹁'’ ][\p{Nd}〇一二三四五六七八九]+)*/u.exec(normalized);
    if (!number) return false;

    const prefix = normalized.slice(0, number.index).trim();
    const suffix = normalized.slice(number.index + number[0].length).trim();
    const digits = number[0].replace(/[〇一二三四五六七八九]/gu, digit => hanDigits.indexOf(digit));
    // An exact count can be grouped in thousands, or in lakhs and crores.
    const grouped = /^\p{Nd}{1,3}([.,٬،⹁'’ ])\p{Nd}{3}(?:\1\p{Nd}{3})*$/u.test(digits) ||
      /^\p{Nd}{1,2}([,٬، ])(?:\p{Nd}{2}\1)+\p{Nd}{3}$/u.test(digits);
    if (!prefix && !suffix) {
      return grouped || (/^\p{Nd}+$/u.test(digits) && !/^\d+$/.test(number[0]));
    }

    if (!grouped && !/^\p{Nd}+(?:[.,٫]\p{Nd}+)?$/u.test(digits)) return false;
    if (!prefix) return COMPACT_COUNT_SUFFIXES.has(suffix);
    if (!suffix) return COMPACT_COUNT_PREFIXES.has(prefix);
    return COMPACT_COUNT_AFFIX_PAIRS.has(`${prefix}|${suffix}`);
  }

  function* metaVideoPlayCounts(text, platform) {
    if (typeof text !== 'string' || !/(?:play_count|view_count)/.test(text)) return;
    const stack = parseJsonBlocksFromText(text);
    if (!stack.length && /^\s*(?:for \(;;\);|[\[{])/.test(text)) {
      for (const line of text.split('\n')) {
        try { stack.push(JSON.parse(line.trim().replace(/^for \(;;\);\s*/, ''))); }
        catch { /* Ignore incomplete Relay records. */ }
      }
    }
    const exact = value => {
      const count = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
      return Number.isSafeInteger(count) && count >= 0 ? count : null;
    };
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      for (const value of Object.values(node)) if (value && typeof value === 'object') stack.push(value);

      const instagram = platform === 'instagram';
      const video = instagram ? node : node.short_form_video_context?.video || node.video || node;
      if (instagram && (node.is_video === false || [1, 8].includes(node.media_type))) continue;
      if (!instagram && video === node && node.__typename !== 'Video' && !node.video_id) continue;
      const id = instagram ? video.code || video.shortcode : video.video_id || video.id;
      if (typeof id !== 'string' && !Number.isSafeInteger(id)) continue;
      if (!(instagram ? /^[\w-]{5,}$/ : /^\d{6,}$/).test(String(id))) continue;

      const plays = exact(video.video_play_count) ?? exact(video.play_count) ?? exact(video.ig_play_count) ??
        exact(node.short_form_video_context?.play_count);
      const reduced = video.play_count_reduced ?? node.short_form_video_context?.play_count_reduced;
      const reducedText = reduced?.text ?? reduced;
      let short = typeof reducedText === 'string' ? reducedText.trim() : reducedText;
      if (typeof short === 'string' && /^\d{1,3}(?:,\d{3})+$/.test(short)) {
        short = short.replaceAll(',', '');
      }
      const views = exact(video.video_view_count) ?? (instagram ? exact(video.view_count) : null);
      const formatted = typeof short === 'string' && isLocalizedPlayCount(short);
      const display = formatted ? short : exact(short);
      const count = plays ?? display ?? views;
      const priority = plays != null ? 3 : display != null ? 2 : 1;
      const postId = node !== video && /^(?:\d{6,}|pfbid[\da-z]+)$/i.test(String(node.post_id))
        ? String(node.post_id) : null;
      if (count != null || postId) yield [String(id), count == null ? null : { count, priority }, postId];
    }
  }

  function extractFromHtml(html, url) {
    const platform = detectPlatform(url);
    const targetId = extractTargetId(url);
    if (targetId && (platform === 'instagram' || platform === 'facebook')) return metaWorkDate(html, platform, targetId);
    if (platform === 'x' && targetId) {
      const xUnix = extractTwitterSnowflakeUnix(targetId);
      if (xUnix) {
        return formatDateResult(xUnix, 'X推文ID解析');
      }
    }
    const patterns =
      platform === 'instagram'
        ? IG_PATTERNS
        : platform === 'tiktok' || platform === 'douyin'
          ? TK_PATTERNS
          : platform === 'kuaishou'
            ? KS_PATTERNS
            : platform === 'xiaohongshu'
              ? XHS_PATTERNS
              : platform === 'x'
                ? X_PATTERNS
                : FB_PATTERNS;

    if (html && typeof html === 'string') {
      const structured = extractStructuredTikTokItems(html);
      if (structured.length > 0) {
        const matched = targetId ? structured.find((it) => it.id === targetId) : structured[0];
        if (matched?.dateResult) return matched.dateResult;
      }

      // 1. Prefer matches near the target video/post ID
      if (targetId) {
        const nearMatch = findMatchNearId(html, targetId, patterns);
        if (nearMatch) return nearMatch;
      }

      // 2. Fallback to JSON-LD blocks
      const ldJsonRegex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
      let ldMatch;
      while ((ldMatch = ldJsonRegex.exec(html)) !== null) {
        try {
          const obj = JSON.parse(ldMatch[1]);
          const candidates = Array.isArray(obj) ? obj : [obj];
          for (const item of candidates) {
            const rawDate = item?.uploadDate || item?.datePublished || item?.dateCreated;
            const unix = parseIsoToUnix(rawDate);
            if (unix) return formatDateResult(unix, 'JSON-LD');
          }
        } catch {
          // ignore malformed JSON-LD
        }
      }

      // 3. Fallback to first matching pattern in full HTML (when no conflicting targetId)
      if (!targetId || (platform !== 'tiktok' && platform !== 'douyin' && platform !== 'x')) {
        for (const { pattern, source, type } of [...patterns, ...META_PATTERNS]) {
          const m = html.match(pattern);
          if (m && m[1]) {
            const unix =
              type === 'iso'
                ? parseIsoToUnix(m[1])
                : type === 'unix_ms'
                  ? Math.floor(Number(m[1]) / 1000)
                  : Number(m[1]);
            if (isValidUnixSeconds(unix)) {
              return formatDateResult(unix, source);
            }
          }
        }
      }
    }

    // 4. ID-embedded timestamp fallbacks (TikTok / Douyin Snowflake, X Snowflake, Xiaohongshu ObjectId)
    if ((platform === 'tiktok' || platform === 'douyin') && targetId) {
      const snowUnix = extractTikTokSnowflakeUnix(targetId);
      if (snowUnix) {
        return formatDateResult(snowUnix, platform === 'douyin' ? '抖音视频ID解析' : 'TikTok视频ID解析');
      }
    }
    if (platform === 'xiaohongshu' && targetId) {
      const xhsUnix = extractXhsObjectIdUnix(targetId);
      if (xhsUnix) {
        return formatDateResult(xhsUnix, '小红书笔记ID解析');
      }
    }

    return null;
  }

  function extractAllIdTimestamps(text) {
    const found = [];
    if (!text || typeof text !== 'string') return found;

    const tsRegex = /\\?"(publish_time|creation_time|created_time|taken_at|taken_at_timestamp|createTime)\\?"\s*:\s*\\?"?(\d{10})\\?"?\b/g;
    const idRegex = /\\?"(id|video_id|code|shortcode)\\?"\s*:\s*\\?"([A-Za-z0-9_-]{5,30})\\?"/g;

    let m;
    while ((m = tsRegex.exec(text)) !== null) {
      const source = m[1];
      const unix = Number(m[2]);
      if (!isValidUnixSeconds(unix)) continue;

      const start = Math.max(0, m.index - 1200);
      const end = Math.min(text.length, m.index + m[0].length + 1200);
      const slice = text.slice(start, end);
      const tsLocalIdx = m.index - start;

      let bestNumericId = null;
      let bestNumericDist = Infinity;
      let bestCodeId = null;
      let bestCodeDist = Infinity;

      let idMatch;
      idRegex.lastIndex = 0;
      while ((idMatch = idRegex.exec(slice)) !== null) {
        const key = idMatch[1];
        const id = idMatch[2];
        const dist = Math.abs(idMatch.index - tsLocalIdx);
        if (key === 'code' || key === 'shortcode') {
          if (dist < bestCodeDist) {
            bestCodeDist = dist;
            bestCodeId = id;
          }
        } else if (dist < bestNumericDist) {
          bestNumericDist = dist;
          bestNumericId = id;
        }
      }

      const result = formatDateResult(unix, `${source} (实时流)`);
      if (!result) continue;
      if (source.startsWith('taken_at')) {
        if (bestCodeId) found.push({ id: bestCodeId, result });
        else if (bestNumericId) found.push({ id: bestNumericId, result });
      } else if (bestNumericId) {
        found.push({ id: bestNumericId, result });
      }
    }
    return found;
  }

  function unescapeJsonUrl(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const url = raw
      .replace(/\\\\\//g, '/')
      .replace(/\\\//g, '/')
      .replace(/\\\\?u002f/gi, '/')
      .replace(/\\\\?u0026/gi, '&')
      .replace(/\\\\?u003d/gi, '=')
      .replace(/\\\\?u0025/gi, '%')
      .replace(/&amp;/g, '&');
    if (!/^https?:\/\//i.test(url)) return null;
    return url;
  }

  const ESCAPED_URL_BODY = String.raw`https?:(?:\\\\|\\[\/uU0-9a-fA-F]|[^"\\])+`;

  const VIDEO_URL_PATTERNS = [
    new RegExp(String.raw`\\?"browser_native_hd_url\\?"\s*:\s*\\?"(${ESCAPED_URL_BODY})\\?"`),
    new RegExp(String.raw`\\?"playable_url_quality_hd\\?"\s*:\s*\\?"(${ESCAPED_URL_BODY})\\?"`),
    new RegExp(String.raw`\\?"browser_native_sd_url\\?"\s*:\s*\\?"(${ESCAPED_URL_BODY})\\?"`),
    new RegExp(String.raw`\\?"playable_url\\?"\s*:\s*\\?"(${ESCAPED_URL_BODY})\\?"`),
    new RegExp(String.raw`\\?"video_versions\\?"\s*:\s*\[\s*\{[^}]*?\\?"url\\?"\s*:\s*\\?"(${ESCAPED_URL_BODY})\\?"`),
    new RegExp(String.raw`\\?"PlayAddr\\?"\s*:\s*\{[^}]*?\\?"UrlList\\?"\s*:\s*\[\s*\\?"(${ESCAPED_URL_BODY})\\?"`),
    new RegExp(String.raw`\\?"playAddr\\?"\s*:\s*\\?"(${ESCAPED_URL_BODY})\\?"`),
    new RegExp(String.raw`\\?"video_url\\?"\s*:\s*\\?"(${ESCAPED_URL_BODY})\\?"`),
    /<meta[^>]+property=["']og:video(?::secure_url)?["'][^>]+content=["'](https?:[^"']+)["']/i
  ];

  function pickBestImageFromUrlList(urlList) {
    if (!Array.isArray(urlList) || urlList.length === 0) return null;
    const cleaned = urlList.map((u) => unescapeJsonUrl(u)).filter(Boolean);
    if (cleaned.length === 0) return null;
    const jpegOrPng = cleaned.find((u) => /\.(?:jpe?g|png)(?:\?|$)/i.test(u));
    return jpegOrPng || cleaned[0];
  }

  function isCleanTikTokCdnUrl(rawUrl) {
    const u = unescapeJsonUrl(rawUrl);
    if (!u) return null;
    try {
      const parsed = new URL(u);
      if (parsed.hostname === 'www.tiktok.com' || parsed.hostname === 'tiktok.com') return null;
      if (parsed.pathname.endsWith('/media-video-hvc1/')) return null;
      return u;
    } catch {
      return null;
    }
  }

  function cleanDouyinOrTikTokUrl(rawUrl) {
    const u = isCleanTikTokCdnUrl(rawUrl);
    if (!u) return null;
    return u
      .replace('/playwm/', '/play/')
      .replace(/^http:\/\/((?:[^/]+\.)?(?:douyinvod|douyinpic|snssdk|zjcdn)\.com)/i, 'https://$1');
  }

  function pickBestTikTokVideoUrl(vid) {
    if (!vid || typeof vid !== 'object') return null;

    // 1a. TikTok bitrateInfo streams (watermark-free)
    if (Array.isArray(vid.bitrateInfo) && vid.bitrateInfo.length > 0) {
      const candidates = [];
      for (const b of vid.bitrateInfo) {
        const urlKey = String(b?.PlayAddr?.UrlKey || b?.PlayAddr?.url_key || '');
        const codecField = String(b?.CodecType || b?.codec_type || '').toLowerCase();
        const keyMatch = urlKey.match(/v[^_]+_([^_]+)_(\d+)p_(\d+)/i);
        const keyCodec = keyMatch ? keyMatch[1].toLowerCase() : '';
        const resNum = keyMatch ? Number(keyMatch[2]) : 0;

        if (codecField.includes('bytevc2') || keyCodec.includes('bytevc2')) continue;

        const urlList = b?.PlayAddr?.UrlList || b?.PlayAddr?.url_list || [];
        const cleanUrl = Array.isArray(urlList)
          ? urlList.map(cleanDouyinOrTikTokUrl).find(Boolean)
          : null;
        if (!cleanUrl) continue;

        const isH264 =
          keyCodec === 'h264' ||
          codecField.includes('h264') ||
          (!keyCodec.includes('bytevc') && !codecField.includes('bytevc'));
        const bitrate = Number(b?.Bitrate || b?.bitrate || (keyMatch ? keyMatch[3] : 0) || 0);
        candidates.push({ url: cleanUrl, resNum, isH264, bitrate });
      }
      if (candidates.length > 0) {
        candidates.sort((a, b) => {
          if (a.resNum !== b.resNum) return b.resNum - a.resNum;
          if (a.isH264 !== b.isH264) return a.isH264 ? -1 : 1;
          return b.bitrate - a.bitrate;
        });
        return candidates[0].url;
      }
    }

    // 1b. Douyin bit_rate streams (watermark-free HD / 1080p / 2K / 4K)
    if (Array.isArray(vid.bit_rate) && vid.bit_rate.length > 0) {
      const dyCandidates = [];
      for (const b of vid.bit_rate) {
        const codec = String(b?.format || '').toLowerCase();
        if (b?.is_bytevc1 === 2 || codec.includes('bytevc2')) continue;
        const urlList = b?.play_addr?.url_list || [];
        const cleanUrl = Array.isArray(urlList)
          ? urlList.map(cleanDouyinOrTikTokUrl).find(Boolean)
          : null;
        if (!cleanUrl) continue;
        const height = Number(b?.play_addr?.height || 0);
        const width = Number(b?.play_addr?.width || 0);
        const resNum = Math.min(height, width) || height || 0;
        const isH264 = !b?.is_h265 && !b?.is_bytevc1;
        const bitrate = Number(b?.bit_rate || 0);
        dyCandidates.push({ url: cleanUrl, resNum, isH264, bitrate });
      }
      if (dyCandidates.length > 0) {
        dyCandidates.sort((a, b) => {
          if (a.resNum !== b.resNum) return b.resNum - a.resNum;
          if (a.isH264 !== b.isH264) return a.isH264 ? -1 : 1;
          return b.bitrate - a.bitrate;
        });
        return dyCandidates[0].url;
      }
    }

    // 2. Watermark-free PlayAddr / playAddr / play_addr_h264 / play_addr
    if (Array.isArray(vid.PlayAddr?.UrlList)) {
      const u = vid.PlayAddr.UrlList.map(cleanDouyinOrTikTokUrl).find(Boolean);
      if (u) return u;
    }
    if (typeof vid.playAddr === 'string') {
      const u = cleanDouyinOrTikTokUrl(vid.playAddr);
      if (u) return u;
    } else if (Array.isArray(vid.playAddr)) {
      for (const entry of vid.playAddr) {
        const u = cleanDouyinOrTikTokUrl(typeof entry === 'string' ? entry : entry?.src);
        if (u) return u;
      }
    } else if (vid.playAddr && typeof vid.playAddr === 'object') {
      const u = cleanDouyinOrTikTokUrl(vid.playAddr.src);
      if (u) return u;
    }
    if (Array.isArray(vid.play_addr_h264?.url_list)) {
      const u = vid.play_addr_h264.url_list.map(cleanDouyinOrTikTokUrl).find(Boolean);
      if (u) return u;
    }
    if (Array.isArray(vid.play_addr?.url_list)) {
      const u = vid.play_addr.url_list.map(cleanDouyinOrTikTokUrl).find(Boolean);
      if (u) return u;
    }
    return null;
  }

  function parseJsonBlocksFromText(text) {
    const roots = [];
    if (!text || typeof text !== 'string') return roots;
    const trimmed = text.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        roots.push(JSON.parse(trimmed));
        return roots;
      } catch {
        // Fall through to script extraction
      }
    }

    const scriptRegex = /<script[^>]+(?:id=["'](?:__UNIVERSAL_DATA_FOR_REHYDRATION__|SIGI_STATE|RENDER_DATA)["']|type=["']application\/(?:ld\+)?json["'])[^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = scriptRegex.exec(text)) !== null) {
      let body = m[1]?.trim();
      if (!body) continue;
      if (body.startsWith('%7B') || body.startsWith('%5B')) {
        try {
          body = decodeURIComponent(body);
        } catch {
          // Ignore malformed URI encoding
        }
      }
      if (!body.startsWith('{') && !body.startsWith('[')) continue;
      try {
        roots.push(JSON.parse(body));
      } catch {
        // Ignore non-JSON script
      }
    }

    // Xiaohongshu / Kuaishou inline SSR state assignments
    const stateRegex = /window\.(?:__INITIAL_STATE__|__APOLLO_STATE__|INIT_STATE)\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/gi;
    let sm;
    while ((sm = stateRegex.exec(text)) !== null) {
      const rawObj = sm[1]
        .replace(/:\s*undefined\b/g, ':null')
        .replace(/\bundefined\b(?=\s*[,\]}])/g, 'null');
      try {
        roots.push(JSON.parse(rawObj));
      } catch {
        // Ignore unparseable JS expressions
      }
    }

    return roots;
  }

  function toCleanXhsImageUrl(imgObj) {
    if (!imgObj || typeof imgObj !== 'object') return null;
    if (typeof imgObj.traceId === 'string' && imgObj.traceId.length > 5) {
      return `https://ci.xiaohongshu.com/${imgObj.traceId}?imageView2/2/w/format/png`;
    }
    const infoList = [imgObj.infoList, imgObj.info_list].find(Array.isArray) || [];
    const raw =
      imgObj.urlDefault ||
      imgObj.url_default ||
      infoList.find((i) => (i?.imageScene || i?.image_scene) === 'WB_DFT')?.url ||
      infoList[0]?.url ||
      imgObj.url;
    const clean = unescapeJsonUrl(raw);
    if (!clean) return null;

    // Extract raw asset token (e.g. 1040g... or notes_pre_post/...) before '!' or '?' watermark suffix
    const tokenMatch = clean.match(/xhscdn\.com\/\d+\/[0-9a-zA-Z]+\/([^!?]+?)(?:!|\?|$)/i);
    if (tokenMatch && tokenMatch[1] && !tokenMatch[1].endsWith('_wm_1')) {
      return `https://ci.xiaohongshu.com/${tokenMatch[1]}?imageView2/2/w/format/png`;
    }
    return clean.replace(/^http:\/\//i, 'https://');
  }

  function extractXhsMediaFromNote(cur) {
    const isVideoNote = cur.type === 'video' || cur.note_card?.type === 'video' || Boolean(cur.video?.media || cur.video?.consumer);
    const vidNode = cur.video || cur.note_card?.video;

    if (isVideoNote && vidNode) {
      const originKey = vidNode?.consumer?.originVideoKey || vidNode?.consumer?.origin_video_key;
      if (typeof originKey === 'string' && originKey.length > 3) {
        return {
          mediaType: 'video',
          videoUrl: `https://sns-video-bd.xhscdn.com/${originKey.replace(/^\/+/, '')}`,
          imageUrls: null
        };
      }
      const streamObj = vidNode?.media?.stream || {};
      const streamCandidates = [
        ...(Array.isArray(streamObj.h264) ? streamObj.h264.map((s) => ({ s, isH264: true })) : []),
        ...(Array.isArray(streamObj.h265) ? streamObj.h265.map((s) => ({ s, isH264: false })) : [])
      ];
      if (streamCandidates.length > 0) {
        streamCandidates.sort((a, b) => {
          const brA = Number(a.s?.avgBitrate || a.s?.videoBitrate || 0);
          const brB = Number(b.s?.avgBitrate || b.s?.videoBitrate || 0);
          if (brA !== brB) return brB - brA;
          return a.isH264 ? -1 : 1;
        });
        const best = streamCandidates[0].s;
        const masterUrl = unescapeJsonUrl(best?.masterUrl || best?.master_url || best?.backupUrls?.[0]);
        if (masterUrl) {
          return {
            mediaType: 'video',
            videoUrl: masterUrl.replace(/^http:\/\//i, 'https://'),
            imageUrls: null
          };
        }
      }
    }

    const rawImages = cur.imageList || cur.image_list || cur.note_card?.image_list;
    if (Array.isArray(rawImages) && rawImages.length > 0) {
      const imageUrls = rawImages.map(toCleanXhsImageUrl).filter(Boolean);
      if (imageUrls.length > 0) {
        return { mediaType: 'images', imageUrls, videoUrl: null };
      }
    }
    return null;
  }

  function extractKuaishouMediaFromPhoto(cur) {
    const atlas = cur.atlas || cur.ext_params?.atlas || cur.ext_params?.single;
    if (atlas && Array.isArray(atlas.list) && atlas.list.length > 0) {
      const cdn = atlas.cdn || atlas.cdnList?.[0]?.cdn;
      if (cdn) {
        const imageUrls = atlas.list
          .map((p) => (typeof p === 'string' ? `https://${cdn}${p.startsWith('/') ? '' : '/'}${p}` : null))
          .filter(Boolean);
        if (imageUrls.length > 0) {
          return { mediaType: 'images', imageUrls, videoUrl: null };
        }
      }
    }

    const reps = cur.manifest?.adaptationSet?.[0]?.representation || cur.videoResource?.h264?.adaptationSet?.[0]?.representation;
    if (Array.isArray(reps) && reps.length > 0) {
      const sorted = [...reps]
        .filter((r) => typeof r?.url === 'string' && /^https?:\/\//i.test(r.url))
        .sort((a, b) => Number(b.bitrate || b.height || 0) - Number(a.bitrate || a.height || 0));
      if (sorted[0]?.url) {
        return { mediaType: 'video', videoUrl: unescapeJsonUrl(sorted[0].url), imageUrls: null };
      }
    }

    const directVid = unescapeJsonUrl(
      cur.photoH265Url || cur.photoUrl || cur.mainMvUrls?.[0]?.url || cur.main_mv_urls?.[0]?.url
    );
    if (directVid) {
      return { mediaType: 'video', videoUrl: directVid, imageUrls: null };
    }
    return null;
  }

  function toOriginalTwimgUrl(rawUrl) {
    const u = unescapeJsonUrl(rawUrl);
    if (!u) return null;
    try {
      const parsed = new URL(u);
      if (parsed.hostname.endsWith('twimg.com') && parsed.pathname.includes('/media/')) {
        const extMatch = parsed.pathname.match(/\.(jpe?g|png|webp)$/i);
        if (extMatch) {
          parsed.searchParams.set('name', 'orig');
          return parsed.toString();
        }
      }
      return u;
    } catch {
      return u;
    }
  }

  function extractXMediaFromNode(cur) {
    const legacy = cur.legacy && typeof cur.legacy === 'object' ? cur.legacy : cur;
    const mediaList = [];

    const directMedia =
      legacy?.extended_entities?.media ||
      cur?.extended_entities?.media ||
      cur?.mediaDetails ||
      legacy?.entities?.media;
    if (Array.isArray(directMedia)) {
      mediaList.push(...directMedia);
    }

    // Handle X Unified Cards (promoted / card-embedded videos)
    const bindings = cur?.card?.legacy?.binding_values;
    if (Array.isArray(bindings)) {
      for (const b of bindings) {
        if (b?.key === 'unified_card' && typeof b?.value?.string_value === 'string') {
          try {
            const uc = JSON.parse(b.value.string_value);
            if (uc?.media_entities && typeof uc.media_entities === 'object') {
              mediaList.push(...Object.values(uc.media_entities));
            }
          } catch {
            // Ignore malformed card JSON
          }
        }
      }
    }

    if (mediaList.length === 0 && Array.isArray(cur?.photos) && cur.photos.length > 0) {
      const photoUrls = cur.photos.map((p) => toOriginalTwimgUrl(p?.url)).filter(Boolean);
      if (photoUrls.length > 0) {
        return { mediaType: 'images', imageUrls: photoUrls, videoUrl: null };
      }
    }

    // A post can hold several videos, or videos next to photos: keep all of them in order.
    if (Array.isArray(directMedia) && directMedia.length > 1 && directMedia.some((m) => m?.video_info)) {
      const items = directMedia.map((m) => {
        if (!m?.video_info) return toOriginalTwimgUrl(m?.media_url_https);
        const mp4s = (m.video_info.variants || [])
          .filter((v) => v?.content_type === 'video/mp4' && typeof v?.url === 'string')
          .sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0));
        return unescapeJsonUrl(mp4s[0]?.url);
      });
      const urls = [...new Set(items.filter(Boolean))];
      if (urls.length > 1) return { mediaType: 'images', imageUrls: urls, videoUrl: null };
    }

    // 1. Check for MP4 videos / GIFs (highest bitrate MP4 variant is always watermark-free)
    const bestVideoUrls = [];
    for (const m of mediaList) {
      const variants = m?.video_info?.variants;
      if (Array.isArray(variants) && variants.length > 0) {
        const mp4s = variants
          .filter((v) => v?.content_type === 'video/mp4' && typeof v?.url === 'string')
          .sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0));
        if (mp4s.length > 0) {
          const clean = unescapeJsonUrl(mp4s[0].url);
          if (clean && !bestVideoUrls.includes(clean)) {
            bestVideoUrls.push(clean);
          }
        }
      }
    }

    if (bestVideoUrls.length > 0) {
      return {
        mediaType: 'video',
        videoUrl: bestVideoUrls[0],
        videoUrls: bestVideoUrls,
        imageUrls: null
      };
    }

    // 2. Check for photos
    const imageUrls = [];
    for (const m of mediaList) {
      if (m?.type === 'photo' && m?.media_url_https) {
        const orig = toOriginalTwimgUrl(m.media_url_https);
        if (orig && !imageUrls.includes(orig)) {
          imageUrls.push(orig);
        }
      }
    }
    if (imageUrls.length > 0) {
      return { mediaType: 'images', imageUrls, videoUrl: null };
    }

    return null;
  }

  function extractStructuredTikTokItems(text) {
    const items = [];
    const roots = parseJsonBlocksFromText(text);
    if (roots.length === 0) return items;

    const visited = new WeakSet();
    const seenIds = new Set();
    const stack = [...roots];

    while (stack.length > 0) {
      const cur = stack.pop();
      if (!cur || typeof cur !== 'object') continue;
      if (visited.has(cur)) continue;
      visited.add(cur);

      if (Array.isArray(cur)) {
        for (let i = cur.length - 1; i >= 0; i--) {
          if (cur[i] && typeof cur[i] === 'object') stack.push(cur[i]);
        }
        continue;
      }

      // Branch A: X / Twitter Tweet object (GraphQL or Syndication JSON)
      const xIdRaw = cur.rest_id || cur.legacy?.id_str || (cur.mediaDetails || cur.photos || cur.video ? cur.id_str : null);
      const xIdStr = xIdRaw !== undefined && xIdRaw !== null ? String(xIdRaw) : '';
      if (/^\d{14,22}$/.test(xIdStr) && !seenIds.has(xIdStr)) {
        const xMedia = extractXMediaFromNode(cur);
        // Also handle syndication single-video format cur.video.variants
        let synVideoUrl = null;
        if (!xMedia && Array.isArray(cur?.video?.variants)) {
          const mp4s = cur.video.variants
            .filter((v) => (v?.type === 'video/mp4' || v?.content_type === 'video/mp4') && v?.src)
            .sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0));
          if (mp4s[0]?.src) synVideoUrl = unescapeJsonUrl(mp4s[0].src);
        }

        if (xMedia || synVideoUrl) {
          const createdRaw = cur.legacy?.created_at || cur.created_at;
          const createdUnix = parseIsoToUnix(createdRaw) || extractTwitterSnowflakeUnix(xIdStr);
          const dateResult = createdUnix ? formatDateResult(createdUnix, 'X推文时间') : null;
          seenIds.add(xIdStr);
          items.push({
            id: xIdStr,
            dateResult,
            mediaType: xMedia?.mediaType || 'video',
            imageUrls: xMedia?.imageUrls || null,
            videoUrl: xMedia?.videoUrl || synVideoUrl || null,
            videoUrls: xMedia?.videoUrls || null,
            isHd: true
          });
        }
      }

      // Branch C: Instagram Post / Carousel object
      const igCode = typeof cur.code === 'string' ? cur.code : typeof cur.shortcode === 'string' ? cur.shortcode : '';
      const hasIgTimestamp = Boolean(cur.taken_at || cur.taken_at_timestamp || cur.media_type);
      if (/^[A-Za-z0-9_-]{5,20}$/.test(igCode) && hasIgTimestamp && !seenIds.has(igCode)) {
        const igUnix = Number(cur.taken_at ?? cur.taken_at_timestamp);
        const igDate = isValidUnixSeconds(igUnix) ? formatDateResult(igUnix, 'taken_at (JSON)') : null;
        const videoVersion = Array.isArray(cur.video_versions) ? cur.video_versions[0]?.url : null;
        const igVideo = videoVersion || cur.is_video === true || Number(cur.media_type) === 2 ||
          cur.product_type === 'clips' || /GraphVideo$/.test(cur.__typename || '');

        if (igVideo) {
          const vUrl = unescapeJsonUrl(videoVersion) || unescapeJsonUrl(cur.video_url);
          if (vUrl) {
            seenIds.add(igCode);
            items.push({
              id: igCode,
              dateResult: igDate,
              mediaType: 'video',
              imageUrls: null,
              videoUrl: vUrl,
              isHd: true
            });
          } else if (igDate) {
            // A profile preview may have a timestamp and cover before the player URL arrives.
            items.push({ id: igCode, dateResult: igDate });
          }
        } else if (Array.isArray(cur.carousel_media) && cur.carousel_media.length > 0) {
          const slides = cur.carousel_media
            .map((m) => unescapeJsonUrl(m?.video_versions?.[0]?.url || m?.image_versions2?.candidates?.[0]?.url))
            .filter(Boolean);
          if (slides.length > 0) {
            seenIds.add(igCode);
            items.push({
              id: igCode,
              dateResult: igDate,
              mediaType: 'images',
              imageUrls: slides,
              videoUrl: null,
              isHd: true
            });
          }
        } else if (Array.isArray(cur.edge_sidecar_to_children?.edges) && cur.edge_sidecar_to_children.edges.length > 0) {
          const slides = cur.edge_sidecar_to_children.edges
            .map((e) => unescapeJsonUrl(e?.node?.video_url || e?.node?.display_url))
            .filter(Boolean);
          if (slides.length > 0) {
            seenIds.add(igCode);
            items.push({
              id: igCode,
              dateResult: igDate,
              mediaType: 'images',
              imageUrls: slides,
              videoUrl: null,
              isHd: true
            });
          }
        } else {
          const singleImg = unescapeJsonUrl(cur.image_versions2?.candidates?.[0]?.url || cur.display_url);
          if (singleImg) {
            seenIds.add(igCode);
            items.push({
              id: igCode,
              dateResult: igDate,
              mediaType: 'images',
              imageUrls: [singleImg],
              videoUrl: null,
              isHd: true
            });
          }
        }
      }

      // Branch D: Xiaohongshu Note object (noteDetailMap / feed / note_card)
      const xhsIdRaw = cur.noteId || cur.note_id || (cur.imageList || cur.image_list || cur.note_card ? cur.id : null);
      const xhsIdStr = typeof xhsIdRaw === 'string' ? xhsIdRaw : '';
      if (/^[0-9a-f]{24}$/i.test(xhsIdStr) && !seenIds.has(xhsIdStr)) {
        const xhsMedia = extractXhsMediaFromNote(cur);
        if (xhsMedia) {
          const rawTime = Number(cur.time || cur.note_card?.time);
          const timeSec =
            rawTime > 1e12 ? Math.floor(rawTime / 1000) : isValidUnixSeconds(rawTime) ? rawTime : extractXhsObjectIdUnix(xhsIdStr);
          const dateResult = timeSec ? formatDateResult(timeSec, rawTime ? 'note.time (JSON)' : '小红书笔记ID解析') : null;
          seenIds.add(xhsIdStr);
          items.push({
            id: xhsIdStr,
            dateResult,
            mediaType: xhsMedia.mediaType,
            imageUrls: xhsMedia.imageUrls,
            videoUrl: xhsMedia.videoUrl,
            isHd: true
          });
        }
      }

      // Branch E: Kuaishou Photo / Video object (visionVideoDetail / Apollo / INIT_STATE)
      const ksIdRaw =
        cur.photoUrl || cur.mainMvUrls || cur.main_mv_urls || cur.manifest || cur.atlas || cur.ext_params?.atlas
          ? cur.id || cur.photoId
          : null;
      const ksIdStr = ksIdRaw !== undefined && ksIdRaw !== null ? String(ksIdRaw) : '';
      if (/^[A-Za-z0-9_-]{8,32}$/.test(ksIdStr) && !/^\d{15,22}$/.test(ksIdStr) && !seenIds.has(ksIdStr)) {
        const ksMedia = extractKuaishouMediaFromPhoto(cur);
        if (ksMedia) {
          const ksTs = Number(cur.timestamp || cur.createTime);
          const ksSec = ksTs > 1e12 ? Math.floor(ksTs / 1000) : ksTs;
          const dateResult = isValidUnixSeconds(ksSec) ? formatDateResult(ksSec, 'timestamp (JSON)') : null;
          seenIds.add(ksIdStr);
          items.push({
            id: ksIdStr,
            dateResult,
            mediaType: ksMedia.mediaType,
            imageUrls: ksMedia.imageUrls,
            videoUrl: ksMedia.videoUrl,
            isHd: true
          });
        }
      }

      // Branch B: TikTok & Douyin item object
      const rawId = cur.id ?? cur.aweme_id;
      const idStr = rawId !== undefined && rawId !== null ? String(rawId) : '';
      const imgPost = cur.imagePost || cur.image_post_info;
      const dyImages = Array.isArray(cur.images) && cur.images.length > 0 ? cur.images : null;
      const hasMedia = Boolean(
        imgPost?.images?.length || dyImages || (cur.video && typeof cur.video === 'object')
      );

      if (/^\d{15,22}$/.test(idStr) && hasMedia && !seenIds.has(idStr)) {
        const unix = Number(cur.createTime ?? cur.create_time);
        const dateResult = isValidUnixSeconds(unix)
          ? formatDateResult(unix, 'createTime (JSON)')
          : null;

        if ((Array.isArray(imgPost?.images) && imgPost.images.length > 0) || dyImages) {
          const rawSlideList = dyImages || imgPost.images;
          const imageUrls = rawSlideList
            .map((slide) =>
              pickBestImageFromUrlList(
                slide?.url_list ||
                  slide?.urlList ||
                  slide?.imageURL?.urlList ||
                  slide?.imageURL?.UrlList ||
                  slide?.display_image?.url_list ||
                  slide?.displayImage?.urlList
              )
            )
            .filter(Boolean);

          if (imageUrls.length > 0) {
            seenIds.add(idStr);
            items.push({
              id: idStr,
              workTitle: cur.item_title || cur.desc,
              dateResult,
              mediaType: 'images',
              imageUrls,
              videoUrl: null,
              isHd: true
            });
          }
        } else {
          let videoUrl = pickBestTikTokVideoUrl(cur.video);
          const uri = cur.video?.play_addr?.uri;
          if (!videoUrl && cur.aweme_id && typeof uri === 'string' && /^[a-zA-Z0-9_-]+$/.test(uri)) {
            videoUrl = `https://aweme.snssdk.com/aweme/v1/play/?video_id=${uri}&ratio=1080p&line=0`;
          }
          if (videoUrl) {
            seenIds.add(idStr);
            items.push({
              id: idStr,
              workTitle: cur.item_title || cur.desc,
              dateResult,
              mediaType: 'video',
              imageUrls: null,
              videoUrl,
              isHd: true
            });
          }
        }
      }

      for (const val of Object.values(cur)) {
        if (val && typeof val === 'object') {
          stack.push(val);
        }
      }
    }

    return items;
  }

  function extractMediaFromHtml(text, url) {
    if (!text || typeof text !== 'string') return null;
    const targetId = extractTargetId(url);
    const structured = extractStructuredTikTokItems(text).filter((item) => item.mediaType);
    if (structured.length > 0) {
      const matched = targetId
        ? structured.find((it) => it.id === targetId)
        : structured[0];
      if (matched) {
        return {
          mediaType: matched.mediaType,
          videoUrl: matched.videoUrl,
          imageUrls: matched.imageUrls
        };
      }
    }
    if (targetId && detectPlatform(url) === 'x') return null;
    const videoUrl = extractVideoUrlFromHtml(text, url);
    if (videoUrl) {
      return { mediaType: 'video', videoUrl, imageUrls: null };
    }
    return null;
  }

  function extractVideoUrlFromHtml(text, url) {
    if (!text || typeof text !== 'string') return null;
    const targetId = extractTargetId(url);
    const structured = extractStructuredTikTokItems(text);
    if (structured.length > 0) {
      const matched = targetId ? structured.find((it) => it.id === targetId && it.videoUrl) : structured[0];
      if (matched?.videoUrl) return matched.videoUrl;
    }
    if (targetId) {
      let searchFrom = 0;
      while (searchFrom < text.length) {
        const idx = text.indexOf(targetId, searchFrom);
        if (idx === -1) break;
        const start = Math.max(0, idx - 2500);
        const end = Math.min(text.length, idx + targetId.length + 4500);
        const slice = text.slice(start, end);
        for (const pat of VIDEO_URL_PATTERNS) {
          const m = slice.match(pat);
          if (m && m[1]) {
            const clean = unescapeJsonUrl(m[1]);
            if (clean) return clean;
          }
        }
        searchFrom = idx + targetId.length;
      }
    }
    for (const pat of VIDEO_URL_PATTERNS) {
      const m = text.match(pat);
      if (m && m[1]) {
        const clean = unescapeJsonUrl(m[1]);
        if (clean) return clean;
      }
    }
    return null;
  }

  function extractAllVideoUrls(text) {
    const found = [];
    if (!text || typeof text !== 'string') return found;

    // First extract structured TikTok items (watermark-free bitrateInfo/playAddr & photo carousels)
    const structured = extractStructuredTikTokItems(text);
    for (const item of structured) {
      if (!item.mediaType) continue;
      found.push({
        id: item.id,
        mediaType: item.mediaType,
        videoUrl: item.videoUrl,
        imageUrls: item.imageUrls,
        isHd: true
      });
    }

    // Notice downloadAddr is intentionally excluded so watermarked TikTok URLs never overwrite playAddr
    const urlRegex = new RegExp(
      String.raw`\\?"(browser_native_hd_url|playable_url_quality_hd|browser_native_sd_url|playable_url|video_url|playAddr)\\?"\s*:\s*\\?"(${ESCAPED_URL_BODY})\\?"`,
      'g'
    );
    const idRegex = /\\?"(id|video_id|code|shortcode)\\?"\s*:\s*\\?"([A-Za-z0-9_-]{5,30})\\?"/g;

    let m;
    while ((m = urlRegex.exec(text)) !== null) {
      const key = m[1];
      const videoUrl = unescapeJsonUrl(m[2]);
      if (!videoUrl) continue;
      const isHd = key.includes('hd');

      const start = Math.max(0, m.index - 2000);
      const end = Math.min(text.length, m.index + m[0].length + 2000);
      const slice = text.slice(start, end);
      const localIdx = m.index - start;

      let bestNumericId = null;
      let bestNumericDist = Infinity;
      let bestCodeId = null;
      let bestCodeDist = Infinity;

      let idMatch;
      idRegex.lastIndex = 0;
      while ((idMatch = idRegex.exec(slice)) !== null) {
        const idKey = idMatch[1];
        const idVal = idMatch[2];
        const dist = Math.abs(idMatch.index - localIdx);
        if (idKey === 'code' || idKey === 'shortcode') {
          if (dist < bestCodeDist) {
            bestCodeDist = dist;
            bestCodeId = idVal;
          }
        } else if (dist < bestNumericDist) {
          bestNumericDist = dist;
          bestNumericId = idVal;
        }
      }

      if (bestCodeId) found.push({ id: bestCodeId, mediaType: 'video', videoUrl, imageUrls: null, isHd });
      if (bestNumericId) found.push({ id: bestNumericId, mediaType: 'video', videoUrl, imageUrls: null, isHd });
    }
    return found;
  }

  // Chromium rejects the whole download when a name has "~", invisible format
  // characters, half of an emoji, or a dot or space at either end.
  function safeFileStem(title, maxLength) {
    const clean = String(title || '')
      .replace(/[\p{Cf}\p{Cs}\p{Noncharacter_Code_Point}]/gu, '')
      .replace(/[<>:"/\\|?*~\p{Cc}]/gu, '_')
      .replace(/^[\s.]+/, '');
    return [...clean].slice(0, maxLength).join('').replace(/[\s.]+$/, '');
  }

  function usesLocalMedia(platform) {
    return ['douyin', 'kuaishou', 'xiaohongshu'].includes(platform);
  }

  function mediaFileExtension(bytes) {
    const tag = (offset, length) => String.fromCharCode(...bytes.slice(offset,offset+length));
    if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpg';
    if (bytes[0] === 137 && tag(1,3) === 'PNG') return 'png';
    if (['GIF87a','GIF89a'].includes(tag(0,6))) return 'gif';
    if (tag(0,4) === 'RIFF' && tag(8,4) === 'WEBP') return 'webp';
    if (tag(4,4) === 'ftyp') {
      const brands = [tag(8,4)];
      const boxSize = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
      for (let offset = 16; offset + 4 <= Math.min(boxSize, bytes.length); offset += 4) {
        brands.push(tag(offset,4));
      }
      if (brands.some(brand => ['avif','avis'].includes(brand))) return 'avif';
      if (brands.some(brand => ['heic','heix','hevc','hevx'].includes(brand))) return 'heic';
      if (brands.includes('mif1') || brands.includes('msf1')) return 'heif';
      if (brands.some(brand => /^(?:isom|iso[2-9]|mp4[12]|avc1|dash|M4V |MSNV|cmf[sc])$/.test(brand))) return 'mp4';
    }
    return null;
  }

  function imageUrlExtension(raw) {
    const url = new URL(raw);
    const format = url.searchParams.get('format');
    const extension = /^(?:jpe?g|png|gif|webp|avif|heic|heif)$/i.test(format) ? format :
      url.pathname.match(/\.(jpe?g|png|gif|webp|avif|heic|heif|mp4)$/i)?.[1];
    return extension?.toLowerCase().replace('jpeg', 'jpg') || '';
  }

  // One name for one work, whatever its link looks like; '' when it cannot be told, which never equals anything.
  function workName(url, id) {
    const platform = url && detectPlatform(url);
    const work = platform && (id || extractTargetId(url));
    return work ? `${platform}/${work}` : '';
  }
  // Older records of Instagram, Facebook and X hold the address of the file; the work is in the file's name then.
  function recordWork(record) {
    const named = workName(record.url);
    if (named) return named;
    const file = /^(ig|fb|x|tk)-\d{8}-([\w-]+?)(?:-\d{2})?(?: ?\(\d+\))?\.\w+$/.exec(record.path?.split(/[\\/]/).pop() || '');
    return file ? `${{ ig: 'instagram', fb: 'facebook', x: 'x', tk: 'tiktok' }[file[1]]}/${file[2]}` : '';
  }
  // A record without an end is not trusted for long: the download was dropped without a word.
  const isRunning = (record) => record.state === 'in_progress' || !record.state && Date.now() - record.at < 600000;
  const isUnknown = (record) => !record.state && !isRunning(record);
  // The works that have been downloaded in full; one of several files is done when every file is.
  function doneWorks(records) {
    const works = new Set();
    const parts = new Map();
    for (const record of records) {
      if (record.state !== 'complete' || record.partial) continue;
      const name = recordWork(record);
      if (!name) continue;
      if (!(record.of > 1)) { works.add(name); continue; }
      const saved = parts.get(name) || new Set();
      parts.set(name, saved.add(record.part));
      if (saved.size >= record.of) works.add(name);
    }
    return works;
  }
  // The title kept with a work, or '' when it is nothing but the site's name.
  function meaningfulTitle(raw) {
    const title = String(raw || '').replace(/^\(\d+\+?\)\s*/, '').replace(/\s*[-|–_•·/]\s*(?:抖音|快手|小红书(?:.*)?|TikTok|Instagram(?: .*)?|Facebook|X)\s*$/i, '').replace(/\s+/g, ' ').trim();
    return /^(?:抖音|快手|小红书|TikTok|Instagram|Facebook|X|https?:.*)$/i.test(title) ? '' : title;
  }

  // One way to write a count everywhere: in full with separators below ten thousand, shortened above, never with
  // a fraction of a play. The exact number belongs in a tooltip.
  const countFormats = new Map();
  function formatCount(value, language = 'zh-CN') {
    if (!Number.isFinite(value)) return '—';
    const whole = Math.round(value);
    const short = Math.abs(whole) >= 10000;
    const key = language + short;
    if (!countFormats.has(key)) countFormats.set(key, new Intl.NumberFormat(language, short ? { notation: 'compact', maximumFractionDigits: 1 } : {}));
    return countFormats.get(key).format(whole);
  }

  globalThis.FBIGParser = {
    formatCount,
    workName,
    recordWork,
    isRunning,
    isUnknown,
    doneWorks,
    meaningfulTitle,
    mediaFileExtension,
    imageUrlExtension,
    safeFileStem,
    formatRelativeTime,
    profileKey,
    usesLocalMedia,
    extractFirstUrl,
    detectPlatform,
    extractTargetId,
    extractTikTokSnowflakeUnix,
    extractTwitterSnowflakeUnix,
    extractXhsObjectIdUnix,
    isVideoOrPostUrl,
    canonicalizePostUrl,
    workKey,
    savedUrl,
    formatDateResult,
    parseIsoToUnix,
    extractFromHtml,
    metaWorkDate,
    metaVideoPlayCounts,
    facebookWorkDates,
    instagramWorkDates,
    instagramVideos,
    instagramUserIds,
    instagramMediaId,
    xiaohongshuVideo,
    readAmount,
    facebookPage,
    workStats,
    parseJsonBlocksFromText,
    workAuthors,
    parseJsonBlocksFromText,
    extractInstagramIdUnix,
    extractAllIdTimestamps,
    extractStructuredTikTokItems,
    extractMediaFromHtml,
    extractVideoUrlFromHtml,
    extractAllVideoUrls
  };
})();
