// Share-page formats adapted from parse-video-py f22d7eb (local-service/LICENSE-upstream).
// Loaded both as a module and as a plain script (image-transfer.html), so it cannot import anything itself.
globalThis.createTraceCutPlatformMedia = (findPageGallery = async () => null, findPageNote = async () => null, startDownload = options => chrome.downloads.download(options)) => {
  const hosts = {
    douyin: ['douyin.com','iesdouyin.com','douyinvod.com','douyinpic.com','byteimg.com','aweme.snssdk.com','365yg.com','v.smtcdns.com'],
    kuaishou: ['kuaishou.com','chenzhongtech.com','yximgs.com','kwimgs.com','gifshow.com'],
    xiaohongshu: ['xiaohongshu.com','xhscdn.com','xhslink.com','xhslink.cn']
  };
  let rulesReady;
  function prepareShareRequests() {
    // Apply the mobile layout only to this extension's share-page requests.
    if (!rulesReady) rulesReady = chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds:[18764],
      addRules:[{
        id:18764, priority:1,
        action:{type:'modifyHeaders',requestHeaders:[{header:'User-Agent',operation:'set',
          value:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'}]},
        condition:{initiatorDomains:[chrome.runtime.id],requestDomains:['iesdouyin.com','v.douyin.com','v.kuaishou.com','chenzhongtech.com','xiaohongshu.com','xhslink.com','xhslink.cn'],resourceTypes:['xmlhttprequest']}
      }]
    }).catch(error => { rulesReady = null; throw error; });
    return rulesReady;
  }

  function checked(raw, platform) {
    const url = new URL(raw);
    if (!['https:','http:'].includes(url.protocol) || url.username || url.password || url.port ||
        !hosts[platform].some(host => url.hostname === host || url.hostname.endsWith('.'+host))) {
      throw new Error('平台返回了不支持的媒体地址');
    }
    url.protocol = 'https:';
    return url.href;
  }

  async function request(url, platform, options = {}) {
    const response = await fetch(checked(url,platform), {credentials:'omit',signal:AbortSignal.timeout(18000),...options});
    checked(response.url,platform);
    if (!response.ok) throw Object.assign(new Error(response.status === 429 ? '平台限制了读取，请稍后再试' : '平台返回 HTTP ' + response.status), {status:response.status});
    return response;
  }

  function pageState(html, name) {
    const match = html.match(new RegExp('window\\.' + name + '\\s*=\\s*([\\s\\S]*?)</script>'));
    if (!match) throw new Error('分享页没有返回作品，链接可能已失效或需要登录');
    // Desktop share pages sometimes contain literal undefined in otherwise JSON data.
    return JSON.parse(match[1].trim().replace(/;$/, '').replace(/"(?:\\.|[^"\\])*"|\bundefined\b/g,
      token => token === 'undefined' ? 'null' : token));
  }

  async function douyin(url, tabId) {
    let id = FBIGParser.extractTargetId(url);
    if (!id) {
      const response = await request(url,'douyin');
      id = FBIGParser.extractTargetId(response.url);
      await response.body?.cancel();
    }
    if (!id) throw new Error('抖音链接没有作品编号');
    const gallery = await findPageGallery('https://www.douyin.com/note/'+id,tabId);
    if (gallery?.images?.length) return {title:gallery.title, time:gallery.published || Number(BigInt(id)>>32n), images:gallery.images};
    if (gallery?.video) return {title:gallery.title, time:gallery.published || Number(BigInt(id)>>32n), video:gallery.video};
    const api = 'https://www.iesdouyin.com/web/api/v2/aweme/slidesinfo/?aweme_ids=%5B'+id+'%5D';
    let work;
    for (const suffix of ['', '&request_source=200']) {
      try {
        const json = await (await request(api+suffix,'douyin')).json();
        work = json.aweme_details?.find(item => String(item.aweme_id) === id);
        if (work) break;
      } catch (error) {
        // Asked to slow down: stop here instead of trying the next address.
        if (error?.status === 429) throw error;
        /* Some share pages only publish embedded metadata. */
      }
    }
    if (!work) {
      const html = await (await request('https://www.iesdouyin.com/share/video/'+id+'/','douyin')).text();
      const state = pageState(html,'_ROUTER_DATA');
      work = Object.values(state.loaderData || {}).flatMap(page => page?.videoInfoRes?.item_list || [])
        .find(item => String(item.aweme_id) === id);
    }
    if (!work) throw new Error('抖音未返回该作品的媒体');
    return {title:work.desc,time:work.create_time || Number(BigInt(id)>>32n),
      images:work.images?.map(img => img.url_list?.[0]),video:work.video?.play_addr?.url_list?.[0]?.replace('/playwm/','/play/')};
  }

  function redbookOriginalImage(image) {
    const keys = [image?.fileId, image?.file_id, image?.traceId, image?.trace_id];
    const variants = image?.infoList || image?.info_list || [];
    const previews = [image?.urlDefault, image?.url_default, image?.url, ...variants.map(item => item?.url)];
    for (const raw of previews) {
      if (!raw || !URL.canParse(raw)) continue;
      const url = new URL(raw);
      if (!hosts.xiaohongshu.some(host => url.hostname === host || url.hostname.endsWith('.' + host))) continue;
      // Signed share URLs prefix the asset key with an expiry and signature.
      const path = url.pathname.slice(1).split('!')[0].replace(/^\d+\/[a-zA-Z0-9_-]+\//, '');
      keys.push(path);
    }
    for (const key of keys) {
      if (typeof key !== 'string' || !key.split('/').every(part => /^[\w-]+(?:\.[\w-]+)*$/.test(part))) continue;
      return 'https://ci.xiaohongshu.com/' + key;
    }
    throw new Error('小红书未返回这张图片的原图地址');
  }

  // The site's own answer first: it has the formats every player knows. The desktop page often lists only newer
  // ones, so what the open page knows is for when the answer is refused or has no video.
  async function redbook(url, tabId) {
    let note = null;
    let problem = null;
    try { note = await requestRedbook(url); } catch (error) { problem = error; }
    if (note && note.type !== 'video' && !note.video) return redbookWork(note, null);
    const answered = note && FBIGParser.xiaohongshuVideo(note, true);
    if (answered) return redbookWork(note, answered);
    const wanted = FBIGParser.extractTargetId(url);
    const known = wanted && await findPageNote(wanted, tabId);
    const video = known?.common || known?.playing || (note && FBIGParser.xiaohongshuVideo(note));
    if (video) return redbookWork(note || known, video);
    if (known?.imageList?.length && known.type !== 'video') return redbookWork(known, null);
    throw problem || new Error('没读到视频地址，请播放几秒后再点');
  }

  async function requestRedbook(url) {
    const response = await request(url,'xiaohongshu',{credentials:'include'});
    const state = pageState(await response.text(),'__INITIAL_STATE__');
    const asked = FBIGParser.extractTargetId(url);
    const id = FBIGParser.extractTargetId(response.url) || asked;
    if (asked && id !== asked) throw new Error('小红书返回了另一篇笔记，请重新复制链接');
    const note = state.noteData?.data?.noteData || state.note?.noteDetailMap?.[id || state.note.currentNoteId]?.note;
    if (!note || (id && note.noteId && id !== note.noteId)) throw new Error('小红书未返回该笔记，请复制带分享参数的完整链接');
    return note;
  }

  function redbookWork(note, video) {
    return {title:note.title || note.desc,time:note.time,video,
      images:video ? [] : (note.imageList || note.image_list)?.map(redbookOriginalImage)};
  }

  async function kuaishou(url) {
    const id = FBIGParser.extractTargetId(url);
    const source = id ? 'https://v.m.chenzhongtech.com/fw/photo/'+id : url;
    let response = await request(source,'kuaishou');
    if (new URL(response.url).pathname.includes('/fw/long-video/')) {
      await response.body?.cancel();
      response = await request(response.url.replace('/fw/long-video/','/fw/photo/'),'kuaishou');
    }
    const state = pageState(await response.text(),'INIT_STATE');
    const photos = Object.values(state).filter(item => item?.result === 1 && item.photo).map(item => item.photo);
    const wanted = id || FBIGParser.extractTargetId(response.url);
    // The page can hold recommended works too: the one asked for, when it says which it is.
    const data = photos.find(photo => wanted && [photo.photoId, photo.id, photo.photo_id].some(value => String(value) === wanted)) || photos[0];
    if (!data) throw new Error('快手未返回该作品的媒体');
    const atlas = data.ext_params?.atlas;
    return {title:data.caption,time:data.timestamp || data.createTime,video:data.mainMvUrls?.[0]?.url,
      images:atlas?.list?.map(path => 'https://'+atlas.cdn[0]+'/'+path)};
  }

  function suffix(bytes) {
    const ext = FBIGParser.mediaFileExtension(bytes);
    if (!ext) throw new Error('媒体地址没有返回可识别的视频或图片');
    return ext;
  }

  async function inspect(url, platform) {
    const response = await request(url,platform,{headers:{Range:'bytes=0-63'}});
    const reader = response.body.getReader();
    const bytes = new Uint8Array(64);
    let offset = 0;
    try {
      while (offset < bytes.length) {
        const {done,value} = await reader.read();
        if (done) break;
        const part = value.subarray(0,bytes.length-offset);
        bytes.set(part,offset);
        offset += part.length;
      }
      return {url:response.url,ext:suffix(bytes.subarray(0,offset))};
    } finally { await reader.cancel(); }
  }

  let creatingDocument;
  async function readImage(url,platform) {
    const path = 'tracecut/background/image-transfer.html';
    const contexts = await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT'],documentUrls:[chrome.runtime.getURL(path)]});
    if (!contexts.length) {
      creatingDocument ??= chrome.offscreen.createDocument({url:path,reasons:['BLOBS'],
        justification:'逐张读取作品图片并交给浏览器下载'}).finally(() => { creatingDocument = null; });
      await creatingDocument;
    }
    const media = await chrome.runtime.sendMessage({target:'image-transfer',url:checked(url,platform),platform});
    if (!media?.url) throw new Error(media?.error || '无法读取作品图片');
    return media;
  }

  function filename(title, time) {
    const safe = FBIGParser.safeFileStem((title || '').trim().split('\n')[0],60);
    let stamp = '发布时间未知';
    if (Number(time)>0) {
      const date = new Date(Number(time)*(time<1e12 ? 1000 : 1));
      if (Number.isFinite(date.getTime())) stamp = date.toLocaleString('sv-SE',{timeZone:'Asia/Shanghai'}).replace(/:/g,'-');
    }
    return (safe || '作品')+'_'+stamp;
  }

  async function download(url,tabId,published,skip,downloads,onStart) {
    const platform = FBIGParser.detectPlatform(url);
    await prepareShareRequests();
    const work = await ({douyin,kuaishou,xiaohongshu:redbook})[platform](url,tabId);
    const gallery = Boolean(work.images?.length);
    const assets = gallery ? work.images : [work.video];
    const stem = filename(work.title,published || work.time);
    if (assets.some(asset => !asset)) throw new Error('平台返回的作品媒体不完整');
    for (const [index,asset] of assets.entries()) {
      if (skip.includes(index)) continue;
      const media = gallery ? await readImage(asset,platform) : await inspect(asset,platform);
      if ((media.ext === 'mp4') === gallery) throw new Error('媒体类型与作品不符');
      const number = gallery ? '-'+String(index+1).padStart(2,'0') : '';
      try {
        if (!downloads.length) await onStart?.();
        const id = await startDownload({url:media.url,filename:stem+number+'.'+media.ext,conflictAction:'uniquify'});
        downloads.push({index,id});
      } catch (error) {
        if (gallery) await chrome.runtime.sendMessage({target:'image-transfer',release:media.url}).catch(() => {});
        throw error;
      }
    }
    return {title:work.title || ''};
  }
  return {download, request, suffix};
};
