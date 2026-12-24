(() => {
  'use strict';
  if (window.__captaeTraceCutNetworkHook) return;
  window.__captaeTraceCutNetworkHook = true;

  const KEYWORDS = [
    'creation_time',
    'publish_time',
    'taken_at',
    'createTime',
    'create_time',
    'uploadDate',
    'datePublished',
    'browser_native_hd_url',
    'browser_native_sd_url',
    'playable_url',
    'video_versions',
    'video_url',
    'playAddr',
    'PlayAddr',
    'play_addr',
    'bitrateInfo',
    'bit_rate',
    'aweme_detail',
    'aweme_list',
    'imagePost',
    'image_post_info',
    'video_info',
    'extended_entities',
    'media_url_https',
    'visionVideoDetail',
    'photoUrl',
    'adaptationSet',
    'atlas',
    'noteDetailMap',
    'imageList',
    'originVideoKey',
    'note_card',
    'favorite_count',
    'viewCount',
    'follower_count',
    'ownerCount',
    'basicInfo',
    'basic_info',
    'red_id'
  ];

  let contentReady = false;
  const earlyBuffer = [];
  const MAX_BUFFER = 50;
  const isMetaSite = /(?:^|\.)(?:facebook|instagram)\.com$/.test(location.hostname);

  function emitPayload(text) {
    if (!text || typeof text !== 'string' || text.length < 20) return;
    if (contentReady) {
      window.dispatchEvent(new CustomEvent('traceflow-network-payload', { detail: text }));
    } else {
      if (earlyBuffer.length >= MAX_BUFFER) earlyBuffer.shift();
      earlyBuffer.push(text);
    }
  }

  function snapshotInitialGlobalState() {
    try {
      if (window.__INITIAL_STATE__?.note?.noteDetailMap) {
        const rawMap = window.__INITIAL_STATE__.note.noteDetailMap;
        const plain = {};
        for (const [k, v] of Object.entries(rawMap)) {
          plain[k] = v?.note ? { note: v.note } : v;
        }
        emitPayload(JSON.stringify({ noteDetailMap: plain }));
      }
    } catch {
      // Ignore Vue proxy / circular ref errors
    }

    try {
      if (window.__APOLLO_STATE__ && typeof window.__APOLLO_STATE__ === 'object') {
        emitPayload(JSON.stringify(window.__APOLLO_STATE__));
      } else if (window.INIT_STATE && typeof window.INIT_STATE === 'object') {
        emitPayload(JSON.stringify(window.INIT_STATE));
      }
    } catch {
      // Ignore
    }
  }

  // Xiaohongshu loads the signed-in account after the page, and keeps it only in the page's own state.
  let sentAccount = '';
  let sentNote = '';
  function snapshotXiaohongshu() {
    const plain = (value) => value?._rawValue ?? value?._value ?? value;
    try {
      const user = plain(window.__INITIAL_STATE__?.user);
      const me = plain(user?.userInfo);
      const page = plain(user?.userPageData);
      const payload = {};
      if (me?.nickname) payload.me = { guest: Boolean(me.guest), user_id: me.userId || me.user_id, red_id: me.redId || me.red_id, nickname: me.nickname, desc: me.desc, images: me.images || me.imageb };
      if (page?.basicInfo?.nickname) payload.page = { basicInfo: { ...page.basicInfo }, interactions: Array.from(page.interactions || [], item => ({ type: item.type, count: item.count })) };
      const text = JSON.stringify(payload);
      if (text.length > 20 && text !== sentAccount) {
        sentAccount = text;
        emitPayload(text);
      }
      // The note that is open, in case its own answer was not seen.
      const id = /\/(?:explore|discovery\/item)\/([\da-f]{24})/i.exec(location.pathname)?.[1];
      const note = plain(plain(plain(plain(window.__INITIAL_STATE__?.note)?.noteDetailMap)?.[id])?.note);
      const full = note && (note.video || note.imageList?.length) ? JSON.stringify({ noteDetailMap: { [id]: { note: { ...note, noteId: note.noteId || id } } } }) : '';
      if (full && sentNote !== id + full.length) {
        sentNote = id + full.length; // It can arrive in parts.
        emitPayload(full);
      }
    } catch {
      // The state is not there yet, or is kept in another way.
    }
  }
  if (/(?:^|\.)xiaohongshu\.com$/.test(location.hostname)) {
    let looks = 0;
    const look = () => { snapshotXiaohongshu(); if (++looks < 12) setTimeout(look, 1000); };
    window.addEventListener('traceflow-content-ready', look);
    window.addEventListener('traceflow-url-change', () => { looks = 6; setTimeout(look, 800); });
  }

  window.addEventListener('traceflow-content-ready', () => {
    contentReady = true;
    while (earlyBuffer.length > 0) {
      const payload = earlyBuffer.shift();
      window.dispatchEvent(new CustomEvent('traceflow-network-payload', { detail: payload }));
    }
    snapshotInitialGlobalState();
  });

  function maybeDispatchPayload(text) {
    if (!text || typeof text !== 'string' || text.length < 20) return;
    if (isMetaSite && /(?:play_count|video_view_count)/.test(text)) {
      emitPayload(text);
      return;
    }
    for (const kw of KEYWORDS) {
      if (text.includes(kw)) {
        emitPayload(text);
        return;
      }
    }
  }

  // Hook fetch
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (...args) {
      const promise = origFetch.apply(this, args);
      promise
        .then((resp) => {
          try {
            if (!resp || !resp.ok) return;
            const ct = (resp.headers.get('content-type') || '').toLowerCase();
            if (ct && !ct.includes('json') && !ct.includes('text') && !ct.includes('javascript')) return;
            resp.clone().text().then(maybeDispatchPayload).catch(() => {});
          } catch {
            // Ignore
          }
        })
        .catch(() => {});
      return promise;
    };
  }

  // Hook XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__fbigUrl = url;
    return origOpen.apply(this, [method, url, ...rest]);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener('load', function () {
      try {
        if (this.responseType === '' || this.responseType === 'text') {
          maybeDispatchPayload(this.responseText);
        }
      } catch {
        // Ignore
      }
    });
    return origSend.apply(this, args);
  };

  // Hook SPA history navigation
  function wrapHistory(methodName) {
    const orig = history[methodName];
    if (typeof orig !== 'function') return;
    history[methodName] = function (...args) {
      const ret = orig.apply(this, args);
      window.dispatchEvent(new CustomEvent('traceflow-url-change'));
      setTimeout(snapshotInitialGlobalState, 250);
      return ret;
    };
  }
  wrapHistory('pushState');
  wrapHistory('replaceState');
})();
