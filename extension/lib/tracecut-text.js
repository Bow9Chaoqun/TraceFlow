/* 溯光面板和工具栏弹窗里，从后台、解析器传过来的说法（错误、下载结果、时间来源）。
 * 它们在 tracecut/ 里一直以中文原文传递和保存（代码按原文判断，存下来的记录也是原文），只在显示的时候翻译（docs/I18N.md 2.4）。
 * 后台加了新的说法，这里也要加，词表里才有它。 */
import { tr, tAny, N_, lang } from './i18n.js';

const KNOWN = [
  // 时间来源
  N_('作品发布时间'), N_('抖音视频ID解析'), N_('TikTok视频ID解析'), N_('小红书笔记ID解析'), N_('X推文ID解析'), N_('X推文时间'), N_('X作品发布时间'),
  N_('页面 <time> 标签'), N_('meta 标签'), N_('meta标签'), N_('视频 ID'),
  // 作者主页读不出作品的原因（profile/scan.js）
  N_('这是私密主页，需要有查看权限的账号'), N_('平台要求安全验证或限制当前网络'), N_('平台要求登录'), N_('平台暂时无法加载作品'), N_('平台返回错误代码 2'),
  // 解析、下载的结果
  N_('已保存'), N_('已开始'), N_('失败'), N_('下载失败'), N_('未找到源'), N_('操作失败'), N_('下载中断'), N_('记录已丢失'),
  N_('下载作品'), N_('下载图文'), N_('下载原片'), N_('下载较慢，请看浏览器下载列表'), N_('扩展后台中断了，请先看浏览器下载列表，没有这个文件再重试'), N_('平台限制读取，稍后再试'), N_('平台限制了读取，请稍后再试'),
  N_('页面加载超时'), N_('作品标签页已关闭'), N_('作品页面已切换'), N_('请输入有效的链接'),
  N_('仅支持抖音、快手、小红书、TikTok、Instagram、Facebook 和 X 链接或口令'),
  N_('未能提取到发布日期（可能需要先在浏览器登录对应账号，或该链接为私密/失效内容）'),
  N_('请输入抖音、快手或小红书作品链接'), N_('无法读取平台媒体'), N_('无法读取作品页面'), N_('不支持的媒体地址'),
  N_('作品已不可用'), N_('请先在网页登录 TikTok'), N_('请先在网页完成 TikTok 验证'), N_('这是图片作品，请使用图片下载入口'),
  N_('播放器暂未提供媒体源'), N_('播放器暂未提供媒体源，将稍后重新读取'), N_('本作品未提供可下载的视频'), N_('需要 TikTok 单条作品链接'),
  N_('读取播放器脚本失败'), N_('浏览器下载超时'), N_('浏览器没有接受下载'), N_('浏览器没有返回下载记录'), N_('浏览器下载未完成'),
  N_('下载已暂停或取消'), N_('应用连接已中断'), N_('等待应用打开后入库'), N_('需要单条公开作品链接'), N_('无法读取作品媒体'),
  N_('作品未返回可下载媒体'), N_('平台媒体地址不受支持'), N_('平台返回了不支持的媒体地址'),
  N_('分享页没有返回作品，链接可能已失效或需要登录'), N_('抖音链接没有作品编号'), N_('抖音未返回该作品的媒体'),
  N_('小红书未返回这张图片的原图地址'), N_('没读到视频地址，请播放几秒后再点'), N_('小红书返回了另一篇笔记，请重新复制链接'),
  N_('小红书未返回该笔记，请复制带分享参数的完整链接'), N_('快手未返回该作品的媒体'), N_('媒体地址没有返回可识别的视频或图片'),
  N_('无法读取作品图片'), N_('平台返回的作品媒体不完整'), N_('媒体类型与作品不符'), N_('作品图片返回了视频文件'),
];
const known = new Set(KNOWN);

const PATTERNS = [
  [/^已保存 (\d+) 张$/, m => tr('已保存 {n} 张', { n: +m[1] })],
  [/^平台限制读取，已保存 (\d+) 张$/, m => tr('平台限制读取，已保存 {n} 张', { n: +m[1] })],
  [/^第 (\d+) 张未返回有效图片$/, m => tr('第 {index} 张未返回有效图片', { index: m[1] })],
  [/^平台返回 HTTP (\d+)$/, m => tr('平台返回 HTTP {code}', { code: m[1] })],
  [/^TikTok 媒体请求返回 HTTP (\d+)$/, m => tr('TikTok 媒体请求返回 HTTP {code}', { code: m[1] })],
  [/^浏览器下载失败：(.+)$/, m => tr('浏览器下载失败：{reason}', { reason: localize(m[1]) })],
  [/^上次下载失败：(.+)$/, m => tr('上次下载失败：{reason}', { reason: localize(m[1]) })],
  [/^读取 TikTok 播放器媒体失败：(.+)$/, m => tr('读取 TikTok 播放器媒体失败：{reason}', { reason: localize(m[1]) })],
  [/^(.+) \(ID匹配\)$/, m => tr('{source}（按作品编号对上）', { source: localize(m[1]) })],
  [/^(.+) \(实时流\)$/, m => tr('{source}（来自网页数据）', { source: localize(m[1]) })],
];

/** 后台传来的原文 → 界面语言；不认识的（网站自己的话、已经翻译过的）原样返回 */
export function localize(text) {
  if (typeof text !== 'string' || !text) return text;
  const code = /^(?:浏览器下载失败|上次下载失败)：([A-Z_]+)$/.exec(text)?.[1];
  if (code) return failureText(code);
  if (lang() === 'zh-CN') return text;
  if (known.has(text)) return tAny(text);
  for (const [pattern, make] of PATTERNS) {
    const found = pattern.exec(text);
    if (found) return make(found);
  }
  return text;
}

/** 浏览器的下载错误代码 → 原因和怎么办。没见过的代码不显示给人看 */
export function failureText(code) {
  if (/^NETWORK_TIMEOUT/.test(code)) return tr('下载超时，请稍后重试。');
  if (/^NETWORK_/.test(code)) return tr('网络连接失败，请检查网络后重试。');
  if (/^FILE_NO_SPACE/.test(code)) return tr('磁盘空间不足，请清理后重试。');
  if (/^FILE_/.test(code)) return tr('无法写入文件，请检查下载文件夹。');
  if (/^SERVER_(?:FORBIDDEN|UNAUTHORIZED)/.test(code)) return tr('服务器拒绝下载，请打开作品页看看能不能播放。');
  return tr('下载没有完成，请重试。');
}

/** 「3 天前」。original 是解析器算好的中文，简体直接用 */
export function ago(date, original) {
  if (lang() === 'zh-CN') return original;
  const seconds = Math.max(0, (Date.now() - date.getTime()) / 1000);
  const format = new Intl.RelativeTimeFormat(lang(), { numeric: seconds < 1 ? 'auto' : 'always' });
  for (const [unit, size, limit] of [['second', 1, 60], ['minute', 60, 60], ['hour', 3600, 24], ['day', 86400, 30], ['month', 2592000, 12]]) {
    const value = Math.floor(seconds / size);
    if (value < limit) return format.format(-value, unit);
  }
  return format.format(-Math.max(1, Math.floor(seconds / 31536000)), 'year');
}
