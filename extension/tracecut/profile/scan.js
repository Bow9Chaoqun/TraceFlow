// Serialized by chrome.scripting and run in the source tab.
function scanProfile(scroll) {
  if (typeof FBIGParser === 'undefined' || !FBIGParser.profileKey) return {needsParser:true};
  const platform = FBIGParser.detectPlatform(location.href);
  const grid = document.querySelector('[data-e2e="user-post-list"],[data-e2e="user-post-item-list"]');
  // Douyin renders unrelated trending permalinks in its footer even when the author's grid is empty.
  const root = platform === 'douyin' ? grid : grid || document.querySelector('main,[role="main"]') || document.body;
  if (!root) return {page: location.href, items: []};
  const account = FBIGParser.profileKey(location.href);
  const items = new Map();
  let lastCard;
  const workRoutes = {
    douyin: /\/(video|note)\/\d+|[?&]modal_id=\d+/,
    kuaishou: /\/(short-video|photo)\/[\w-]+|[?&]photoId=/,
    xiaohongshu: /\/(explore|discovery\/item|user\/profile\/[\da-f]{24})\/[\da-f]{24}/i,
    instagram: /\/(p|reel|tv)\/[\w-]+/,
    facebook: /\/(posts|videos|reel)\/[\w-]+|[?&](story_fbid|fbid|v)=\w+/,
    tiktok: /\/@[\w.-]+\/(photo|video)\/\d+/,
    x: /^\/[\w]+\/status\/\d+\/?$/
  };
  for (const anchor of root.querySelectorAll('a[href]')) {
    if (!URL.canParse(anchor.href, location.href)) continue;
    const url = new URL(anchor.href, location.href);
    if (!account || !/^https?:$/.test(url.protocol) || FBIGParser.detectPlatform(url.href) !== platform ||
        !workRoutes[platform]?.test(url.pathname + (platform === 'x' ? '' : url.search))) continue;
    if (anchor.closest('aside,nav,header,[role="navigation"],[role="complementary"]')) continue;
    if (['x','tiktok'].includes(platform) && url.pathname.split('/')[1].replace(/^@/,'').toLowerCase() !== account.split('/')[1]) continue;
    if (platform === 'instagram' && /^\/[^/]+\/(?:p|reel|tv)\//.test(url.pathname) &&
        url.pathname.split('/')[1].toLowerCase() !== account.split('/')[1]) continue;
    const fbOwner = platform === 'facebook' && /^\/([^/]+)\/(?:posts|videos)\//.exec(url.pathname);
    if (fbOwner && fbOwner[1].toLowerCase() !== account.split('/')[1]) continue;
    const xhsOwner = platform === 'xiaohongshu' && /^\/user\/profile\/([^/]+)\//.exec(url.pathname);
    if (xhsOwner && xhsOwner[1] !== account.split('/')[1]) continue;
    const id = FBIGParser.extractTargetId(url.href) || url.searchParams.get('story_fbid') || url.searchParams.get('fbid') || url.pathname.split('/').filter(Boolean).pop();
    const card = anchor.closest('article,[data-testid="tweet"],section.note-item,[data-e2e="user-post-item"]') || anchor;
    const title = (card.querySelector('[data-testid="tweetText"],.title')?.textContent || anchor.getAttribute('aria-label') ||
      card.querySelector('img[alt]')?.alt || anchor.title || card.innerText || '').trim().slice(0,180);
    if (!items.has(id) || title) items.set(id,{ id, url:url.href, title });
    lastCard = card;
  }
  if (scroll) {
    lastCard?.scrollIntoView({block:'end',behavior:'instant'});
    let parent = lastCard?.parentElement;
    while (parent && !(parent.scrollHeight > parent.clientHeight && /auto|scroll/.test(getComputedStyle(parent).overflowY))) parent = parent.parentElement;
    (parent || document.scrollingElement)?.scrollBy({top:innerHeight,behavior:'instant'});
  }
  const text = items.size ? '' : (root.innerText?.slice(0,2200) || '');
  const reasons = [
    [/私密主页|私人帳號|this account is private/i, '这是私密主页，需要有查看权限的账号'],
    [/网络存在风险|安全限制|验证码|安全验证|verify you are human|captcha/i, '平台要求安全验证或限制当前网络'],
    [/登录后查看|登录即可查看|登录后继续|log in to (view|continue)|sign in to (view|continue)|请先登录/i, '平台要求登录'],
    [/服务异常|發生錯誤|发生错误|something went wrong|稍後再試/i, '平台暂时无法加载作品'],
    [/^\s*\{.*"result"\s*:\s*2[,}]/, '平台返回错误代码 2']
  ];
  const blocked = reasons.find(([pattern]) => pattern.test(text))?.[1] || '';
  // The author's name as the tab says it, on the sites whose address holds a number instead.
  const named = {douyin:/^(.{1,60}?)的(?:抖音|主页)/, xiaohongshu:/^(.{1,60}?) - 小红书/, kuaishou:/^(.{1,60}?)(?:的个人主页|-快手)/, facebook:/^(.{1,80}?) \| Facebook/}[platform];
  const author = named?.exec(document.title.replace(/^\(\d+\+?\)\s*/,''))?.[1].trim() || '';
  return { page:location.href, items:[...items.values()], blocked, author };
}
