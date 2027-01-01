# 溯光 TraceFlow fork changes

Based on [Captae v0.3.0](https://github.com/sol1560/Captae/tree/v0.3.0), under the original AGPL-3.0-or-later license.

## 0.4.1 — repository navigation

- Manual release notes/download links, browser-extension install links, the product website, Windows/Linux package metadata and the iOS source-code entry now point to `Bow9Chaoqun/TraceFlow`.
- Release-signing defaults and Windows/Linux update-channel checks use the same fork; generated release notes follow the selected repository.
- A repository-link regression check covers product entry points and the built extension popup. Upstream attribution and third-party source/license references remain intact.
- Existing React UI and download/library/AI behavior are unchanged. The abandoned SwiftUI reconstruction is not included.

## Changes

- TikTok's in-page download button can read the current video's player/rehydration media in the browser session, following the approach in the user-supplied TraceCut 2.0.3 extension. It does not re-request the TikTok work page through yt-dlp when usable browser media is available.
- The browser sends the actual MP4 in bounded chunks through the existing native messaging bridge. Captae checks the source host, MP4 header, decoded video track and duration, then adds it to the regular video library. Existing files are never overwritten.
- A plain non-YouTube HTTP 403 is reported as a rejected extractor request, rather than asserted to be a CAPTCHA. Existing YouTube 403/token retry behavior remains unchanged. Explicit CAPTCHA/bot challenges still keep their verification handling. No CAPTCHA solver, challenge bypass, proxy rotation or third-party parsing service was added.
- A new editable SVG icon and matching macOS, Windows and browser-extension icon assets distinguish this fork.
- Application updates use `Bow9Chaoqun/TraceFlow` GitHub Releases with a new fork-only public key and signed version checks. The original author's update channel and signing key are not used. The private key remains in ignored local `keys/`; yt-dlp's own update system is unchanged.

## TraceCut 2.0.3 workspace

The user-supplied extension is included under `extension/tracecut/`. It runs inside Captae's single MV3 extension, not as a second installed extension. The toolbar popup is now the standalone TraceFlow workspace. The secondary desktop-tools panel remains accessible from it. The workspace keeps the originating tab for current-page detection.

| Original feature | Integration | Validation |
| --- | --- | --- |
| Douyin, Kuaishou, Xiaohongshu, TikTok, Instagram, Facebook, X date parsing | Shared parser, initial-page data, network events and SPA detection retained | Seven route/ID fixtures; live TikTok sample |
| Current-page date badge, copy time, dismissal | Original content module retained on the seven supported sites | Syntax/asset checks; live browser check pending |
| Manual shared-link/text lookup and recent history | Workspace link lookup, optional background tab parsing | Unsupported-link checks; parser fixtures |
| Automatic collection with enable/disable and deduplication | Browser extension local storage, maximum 500 entries | Concurrent-write/dedup/disabled-collection tests |
| CSV export and copy table | Original workspace actions retained | Assets checked; browser actions pending |
| Author profile scan, continue loading, select all and batch downloads | Profile workspace and isolated background source tabs retained | Files/path checks; per-site live scans pending |
| Douyin/Kuaishou/Xiaohongshu share-page media and original images | Original platform adapters, mobile share-page request rule and offscreen image owner | Kuaishou fixture parsed and completed through browser download adapter |
| TikTok original media and image posts | Browser player/structured data plus original download fallback | Known video downloaded with original TraceCut; Captae import core tests |
| Instagram/Facebook/X media, galleries, network detection and view counts | Original parser/content modules retained | Syntax/asset checks; real account samples pending |
| Original update endpoint | Replaced by TraceFlow signed GitHub updates | No TraceCut localhost service dependency |

When Captae's native extractor reports verification/login/unsupported errors on these sites, its menu now also offers a **TraceCut** browser download attempt. Errors remain visible if the platform actually denies access. TraceCut downloads use the browser's normal Downloads folder; the TikTok in-player MP4 path additionally imports into the local library when the desktop backend is already running; otherwise it saves directly through the browser. Existing TraceCut extension history lives in its own extension profile and is not automatically migrated into Captae's new storage.

Additional MV3 permissions: `downloads` (browser files and progress), `scripting` (read matching work/profile tabs), `offscreen` (image blob lifetime), and `declarativeNetRequestWithHostAccess` (mobile layout only for extension-initiated share-page requests). Minimum Chromium version is 116 for the offscreen contexts API. No external dependency was added.

This is a source feature transplant with the limitations recorded above, not a claim that all platforms have passed live download tests or can always avoid verification.

## Scope

The browser-session path applies to TikTok video downloads from the video player's Captae menu when the page can supply matching media. Link-only CLI/MCP downloads and audio extraction retain their existing yt-dlp path. It does not promise all TikTok videos can be accessed without login or verification. Browser MP4 transfers are limited to 256 MiB.

## Build and checks

Use the project's AGENTS.md and docs/DESIGN.md. Build development apps with identifier `app.captae.dev` and a separate `CAPTAE_HOME`; never run development apps against production data.

```sh
node --test scripts/test-extension.mjs scripts/test-tracecut.mjs
cargo test -p captae-core --lib
python3 scripts/i18n.py check --strict
cd apps/desktop && npm ci && npm run build
# Back at the repository root, with tauri-cli and sidecars available:
scripts/build-release.sh
```

The Mac release from this fork may be locally signed without Apple notarization; inspect the release notes for its signing and validation status. Original authorship and third-party notices are retained.

## Root cause and regression evidence

The supplied TikTok work `7712823127293709590` played normally in Chrome. Original Captae's browser job failed with `Unable to download webpage: HTTP Error 403: Forbidden`, which its generic error classifier labeled `need_verify`. The original TraceCut browser-session download completed for the same work. These facts support a browser-session fallback and correcting the unsupported CAPTCHA inference; they do not establish that every 403 has the same cause.

Core unit tests: 286 passed, including the expanded seven-platform plain-403/challenge regression and updated HLS rejection classification. Local real-FFmpeg download/conversion fixture: passed. Extension tests: 21 passed (including module protocol separation and share-page download completion). Frontend production, mock and popup builds passed. Strict translation checks passed for Captae's eight languages; imported TraceCut UI retains its original Chinese language. Windows compilation could not run because the GNU Windows Rust target is absent; Linux Docker checks could not run because the local daemon is stopped. macOS release bundle checks and final installation status must be confirmed separately.

## Packaging regression

The first local-signed release check exposed a Python framework packaging failure: Tauri dereferenced `_internal/Python` into a standalone file with the same SHA-256 as the source binary, but `codesign -vv` rejected its missing framework Info.plist context. The original source symlink verified successfully. The release script now restores the validated yt-dlp directory using `ditto` before sealing the app, preserving the original framework links and signatures.

## Independent browser operation and branding

The main extension workspace no longer checks whether the desktop app is open. Seven-platform links use browser-only TraceCut adapters. Captured direct media and direct file URLs go straight to the browser download manager. Unsupported-page extraction and HLS/DASH merging use the installed local engine on demand. On macOS the native launcher now passes `--args --background`, so it can start without the main window. The secondary media panel also permits operations while its connection state is `off`; real host-missing errors remain meaningful for desktop-only work.

Visible product name: **溯光 TraceFlow**; application and installer name: **TraceFlow.app** and **TraceFlow_0.3.2_aarch64.dmg**. Internal `captae` CLI/protocol names, bundle identifier and existing data paths remain compatible with previous installations, preserving the local library and native messaging connection. Original project attribution is retained.

## Publishing future updates

Bump the workspace, Tauri, npm and extension versions together, test, commit and push to this repository. With Tauri CLI and sidecars installed, run `scripts/release-traceflow.sh v<version>` on the maintainer Mac. It builds the app, restores framework links, creates and verifies the signed update archive, produces `latest.json`, stages a draft release, uploads its assets and publishes it. The updater chooses `darwin-aarch64-app`; other platform builds are not advertised by this Mac-only release. Never replace `keys/updater.key` after publishing: installed clients trust its public key. Keep a private offline backup of the key; the key and its local generation log are ignored by Git.

The app's **检查更新 / Check for updates** action reads only this fork's channel. Installed 0.3.1 clients can update to 0.3.2 using the same signing key and release channel.


## 0.3.2: download receipts, desktop handoff and Codex

Root causes confirmed in source and live browser testing:

- Browser-only paths saved files without a library registration message. The persistent `traceflow_downloads` receipt ledger now records download IDs, original paths, source URLs, completion, library IDs and missing-file status. Failed imports remain queued. Each successful native handshake and periodic alarm retries them without launching the desktop app. The new authenticated `browser-sync` endpoint registers the original file, validates media streams with ffprobe and deduplicates by path. It does not copy or move the download. Library queries already calculate `exists` from the real file, and receipt polling emits library refresh events. Removing a file keeps its library record marked missing.
- TikTok signed CDN URLs were being passed into the native extractor. For an online extension, ordinary TikTok desktop MP4 jobs now use a single-claim browser handoff and reuse the completed browser file. Existing extractor, audio and conversion paths remain available. Browser adapters now wait for actual completion before closing their temporary page. The reader no longer accepts a different source-tab work ID, swallows injection errors, or stops hydration retries at the first error result.
- Popup viewport-relative width caused intrinsic sizing to collapse. Explicit popup sizing, complete time strings, accessible three-tab navigation, progressive disclosure and desktop tokens replace the earlier mixed visual styles. The floating time label now uses dark text; its download action remains visible. Library and AI shortcuts open the actual desktop routes, rather than a second extension workbench.
- The AI assistant defaults to Codex MCP; the existing configured local bridge exposes all existing media tools. A local `codex://local` provider handles the app's translation, categorisation, JSON and image requests through the signed-in Codex CLI. Normal desktop startup selects it only if no model service was previously configured and Codex is installed. TraceFlow does not read Codex tokens. Requests use a temporary private directory, stdin, read-only sandbox, no user MCP configuration and disabled shell/web/image-generation tools. OpenAI-compatible API settings remain available; an API key is separately required for the official OpenAI API.

Validation for this version:

- `cargo test -p captae-core --lib`: 290 passed; one account-dependent test excluded from the regular suite.
- `cargo test -p captae-core codex::tests::local_codex_can_read_images_and_return_json -- --ignored`: passed with the local signed-in account; correctly identified a red image and returned JSON.
- `node --test scripts/test-extension.mjs scripts/test-tracecut.mjs scripts/test-standalone.mjs scripts/test-download-ledger.mjs`: 27 passed.
- Desktop typecheck, production and extension builds, all extension JS syntax checks, strict eight-language dictionary checks, package checks and signed-update verification passed.
- Live Chrome background-link download of the supplied TikTok video succeeded: 576×1024, audio + video, 19.3 seconds, 1,727,722 bytes. Its persistent receipt was visible as waiting for the desktop app. A second live in-page TikTok download also completed.

Limits: genuine login, CAPTCHA and private-content requirements remain. The live browser success above is not a claim that every site or every 403 is fixed. Only Apple Silicon macOS binaries are published here; Windows cross-check and Linux runtime remain unverified in this environment. The package is locally signed, without Apple notarisation. UI typography intentionally follows the desktop's Geist family despite the generic design detector's font-popularity warning.


### Follow-up: feed and profile sniffing

A live audit of the installed 0.3.1 queue found eight failed CDN jobs whose page URLs were TikTok home, explore or author profiles. They contained no recoverable work ID. Discovery now asks the visible player for a matching work URL and ID, replaces raw CDN entries with that single work, and forwards the canonical work page to the desktop. Stale or mismatching metadata is rejected. Desktop routing prefers the job's canonical URL even if its originating tab was a profile/feed page. Legacy raw-CDN-only jobs fail with an explicit request to add the actual work link, instead of repeating an unexplained 403. This cannot reconstruct missing historical work IDs. The profile/feed and legacy-job regression tests passed.

TikTok download filenames now prefer the matching work caption. The same caption is recorded for library registration; UTF-8 byte limits, path characters and reserved names are handled. Work IDs remain the fallback when the page supplies no caption. Existing ID-named files are preserved.

## 0.3.3: bulk cleanup of missing library files

The library's multi-select toolbar previously offered conversion, concatenation, tags and categories only. Its query had no missing-file predicate, so filtering a loaded page in the frontend would miss records on later pages.

- Library → Filter → Show missing files only narrows the list using filesystem checks before pagination. Filter → Clean up missing media previews every missing item matching the current search, category and filters, including unloaded pages. Multi-select → Clean up missing items limits the preview to the selected records.
- Confirmation shows the number of records and sample titles, warns about moved files/disconnected disks and states that record removal cannot be undone. Cancel receives initial focus; closing returns to the filter control. An in-flight request cannot be submitted twice or dismissed. Empty, retry, completion and partial-cover-failure states are explicit, in all eight interface languages.
- `Library::cleanup_missing` accepts the confirmed IDs, deduplicates them and rechecks paths. Existing/restored files, inaccessible paths and already removed records are skipped. Record/FTS changes are transactional. It never deletes original media. Only unshared covers inside the canonical application thumbnail cache may be removed; external images, symlink escapes and covers used as another asset's original or thumbnail are retained. Cover deletion failures are counted separately. The desktop emits a library refresh for counts, categories and the current view.

Validation: a pre-change regression proved the missing predicate was ignored (3 records returned instead of 2). Five added safety/regression tests cover missing filtering and pagination, restored files, duplicates and repeat calls, shared/external covers, symlink escapes, filesystem errors, cover-cleanup failure and database rollback. `cargo test -p captae-core --lib`: 295 passed, 1 ignored; desktop/CLI check, frontend typecheck and mock build passed; 27 extension tests and strict eight-language checks passed. Real UI interaction against the isolated mock library removed 2 missing records and 1 cached cover while retaining normal media; German confirmation layout and Escape cancellation were checked. No cleanup was run on the user's real library.

Platform limits remain: Windows compilation could not run without the cross target, and the Docker daemon was unavailable for Linux validation. This release contains an Apple Silicon macOS package. Missing means absent from the registered local path, not a remote website availability check.

Separate TikTok diagnostic: work `7712874725143416087` has a completed historical job and a later failed browser handoff reporting no media source. This is distinct from a missing work ID or a confirmed HTTP 403. Its intermittent player-extraction cause has not yet been reproduced; 0.3.3 does not claim to fix it.


## 0.3.4: bounded automatic download recovery

Confirmed causes: only rate-limited jobs had scheduled retries; browser failures became untyped strings; retry counters were omitted from saved jobs; TikTok page probing mixed readiness checks with transfers and stopped after 18 seconds. The supplied TikTok work could be downloaded after its player loaded, supporting a transient-readiness path without proving that every 403 has that cause.

- Temporary network/player failures recover after 5, 15 and 45 seconds (at most three automatic retries). Browser media 403 uses a smaller 10/30-second budget with a fresh work page. Existing rate-limit delays remain 15/45 minutes. Login, verification, deletion, disk, unsupported content, DRM, recordings and postprocessing do not loop automatically.
- Browser errors retain machine codes through the native bridge. Page readiness is checked separately for up to 60 seconds; individual fetches and the overall candidate loop have finite deadlines. Existing work IDs must match. Visible verification and login/deleted pages stop recovery. Standalone TikTok attempts can make one internal recovery; desktop-managed attempts use the desktop retry budget.
- Retry counts and deadlines survive restart. Automatic retry re-reads expiring extractor metadata. The failure menu exposes Pause automatic recovery; pausing/removing cancels scheduled retries, and a negotiated native heartbeat stops an owned active browser transfer. Completed files are kept.
- A durable browser work checkpoint records returned download IDs. A restarted service worker acknowledges the existing files instead of starting another copy. Failed native acknowledgements retain the checkpoint. The minute alarm also resumes processing. Protocol negotiation avoids sending heartbeat messages that older desktop builds could mistake for a new work claim.
- Browser handoff is explicitly desktop-only, so non-desktop core configurations do not depend on the desktop web module.

Validation: a pre-change regression confirmed that Network failures had no retry deadline. `cargo test -p captae-core --lib`: 299 passed, 1 ignored. 35 extension tests passed, including readiness, terminal failure stops, cancellation, durable checkpoint resumption, lost acknowledgements and protocol compatibility. The broker integration test observed a real scheduled automatic retry and then a terminal verification stop. Desktop/CLI check, frontend typecheck, mock build and strict translations passed. Mock UI showed a recovery countdown and the pause entry. Original media was not removed by tests. Packaging and update signatures are checked separately before publication.

Limits: this is bounded recovery for classified transient errors, not a promise to defeat login/verification or make unavailable media downloadable. Real-site failures vary; the deterministic end-to-end recovery fixture provides repeatable evidence. The other five approved library features are tracked in TRACEFLOW_ROADMAP.md and are not part of this version.

## 0.4.0: media workspace tools

The user approved all six roadmap items and staged signed GitHub updates. Automatic recovery shipped first as 0.3.4; 0.4.0 adds the remaining library tools under **素材工具**, using the existing desktop components and design tokens.

- **Relink files:** native file/folder chooser, bounded folder scan (10,000 entries / depth 8), candidate preview and per-item choice. A cached SHA-256 can identify a renamed file; legacy files without a fingerprint are matched by size/name and require explicit confirmation, or can be selected manually. Recheck the candidate hash, media type and confirmed absence of the original immediately before updating its path. Retain notes, tags and category. Unverified replacements discard stale transcript indexes. No original file is moved or deleted.
- **Duplicate review:** SHA-256 exact groups and distinct source-work groups, with resolution/size ranking. Profile URLs are not work identity. This view never deletes files automatically.
- **Content search:** index website/local speech-recognition subtitles with cue times, include saved clips and notes, and distinguish text metadata matches from timed matches. Optional AI keyword expansion uses the configured model, sends only the query and falls back to local keyword search. This is transcript/notes search, not visual scene recognition. New transcription is explicit and requires the existing speech-recognition components when website subtitles are unavailable.
- **Notes and saved clips:** durable per-asset documents, optimistic revision checks, validated ranges, timestamp navigation and precise export through the existing trim/import path. Missing originals keep their notes readable; playback/export stays unavailable. Removing a library record also removes its associated notes/clips, now stated in cleanup confirmation.
- **ZIP packages:** choose from selected/currently loaded items; bundle originals, available covers, timed SRT or existing text transcript, notes JSON and relative-path manifest/source links. Missing files are reported. Refuse overwriting an existing ZIP; avoid media-name collisions; cancel and remove partial output. Source media stays in place.
- Hashing/scanning/export run in cancellable background tasks. The modal reserves its own task ID so Cancel does not stop another task. Existing downloads, browser receipts and library ingestion remain unchanged. No new extension permission or dependency was added.

Validation:

- `cargo test -p captae-core --lib`: 306 passed, 1 existing ignored. Seven workspace-specific tests cover durable notes/revision conflicts, exact/source matching, changed-file checks, relink preservation, timed search/fallback and ZIP integrity/cancellation.
- `TRACEFLOW_MEDIA_FIXTURE=<temporary 30-second H.264 MP4> TRACEFLOW_FFMPEG=<local ffmpeg> cargo test -p captae-core --test library_workspace -- --ignored`: passed. Actual FFmpeg probing, cover generation, renamed-file relink, byte duplicate detection, 12.5-second cue search, exact 3-second trim/import and package contents verified in a temporary library.
- Desktop/CLI compilation, frontend typecheck, production and mock builds, and strict eight-language checks passed. The inherited extension recovery fixtures remain part of regression validation.
- Browser mock UI exercised review/confirmation, notes, clips, searches, export and a 900px window. A temporary playable fixture verified actual media `currentTime=12.5`, `duration=30`, `paused=true`, readyState 4, no playback error. That fixture was removed from the mock source before packaging.
- macOS arm64 package and signed updater are verified by the release scripts. Windows target compilation was attempted but the target/toolchain is unavailable on this host; Docker's daemon is unavailable, so no Windows/Linux runtime result is claimed. No live-site CAPTCHA or persistent platform refusal is claimed fixed by these library additions.

## 0.5.0 · Agent-Reach 联网采集

- 在现有 AI 助手页增加联网采集：渠道状态、搜索、链接正文、评论和字幕，结果可打开来源或发送到现有下载队列。
- 可选调用本机已安装 Agent-Reach，严格只读，限制参数、响应体和执行时间；不自动安装、登录、切换账号或重试验证/限流。
- 增加 MCP `internet_channels` / `internet_query`，复用原有访问与工具开关；保留结构化平台错误和部分结果。
- Skill 预览、名称、说明和导出目录统一为 TraceFlow；内部 MCP/可执行文件标识保留兼容。
- 保留原桌面 UI，未恢复已取消的 SwiftUI 重构。

## 0.6.0 · Iterlay 素材与创作接入

- 素材库「素材工具 → 发送到 Iterlay」支持选择有效图片、视频进入现有 AI 助手页；选择画板发送，结果可复制回素材库。
- 原生本机认证桥接，凭证留在后端；显式选择用户数据目录，不扫描或导出模型密钥。
- 导入生成文件为 TraceFlow 自有副本，防止重复入库和覆盖现有文件；部分失败逐项显示。
- 手动生成图片或默认 5 秒纯文字视频，复用 Iterlay 模型配置；不自动提交、不自动重试、不意外上传其他画板素材。
- 保存最近任务编号并手动查询状态。保留原 UI、下载功能及此前 Agent-Reach 接入。

## 0.7.0 · 首屏联网采集

- 首页输入框增加「下载 / 联网采集」切换，按输入自动判断关键词搜索或网址读取，支持平台和操作选择。
- 结果直接显示在输入框上方，可收起再展开、读正文、打开来源或送到现有下载队列。
- 首页和 AI 助手共用结果渲染与平台错误说明；检索链接校验拒绝把带凭证的网址误发为搜索词。
- 修正高级采集页的输入标签和渠道状态说明；原生表单处理中文输入法确认，保留原下载格式、预设和快捷键。
- 本次不修改下载、素材库或 Iterlay 业务内核。

## 0.7.1 · 抖音文案与采集入口修复

- 删除 AI 助手页重复的采集查询表单，保留渠道状态、刷新和配置说明，查询统一使用首屏入口。
- 抖音个人页弹窗的 modal_id 识别为单条作品，避免直接使用 CDN 默认的“下载.mp4”文件名。
- 优先复用同一作品编号的网页媒体和文案，继续校验媒体域名与文件内容；缓存编号不匹配时拒绝复用。
- 保留平台解析出的文案，用于下载回执与素材库标题。现有文件、素材记录不自动重命名或覆盖。

## 0.7.2 · 封面、素材状态与 Meta 卡片元数据

- 完成任务优先显示素材库本地封面；浏览器下载、队列恢复、完成事件使用一致的展示元数据。
- 按实际媒体类型标注音频轨道，保留视频原有清晰度信息；不为纯音频伪造视频封面。
- 完成记录显示对应的去重在库素材数，并区分文件缺失、素材已移除和未关联状态；删除或导入后、窗口重新聚焦时刷新。
- 失效素材不再提供无效的查看、文件显示操作。历史记录保留，不自动重导入或删除任何素材。
- Instagram / Facebook 发布日期显示在卡片播放量上方；支持 CSS 背景预览、真实零播放量和未提供数据状态。
- 隔离 TraceFlow 的网页事件和样式命名空间，避免旧 TraceCut 提前消费初始页面数据；Instagram 个人页日期按作品编号独立索引。
- 保留既有桌面 UI、下载和素材库功能；新增界面字符串覆盖全部八种语言。

## 0.8.0 · 插件新面板与下载、素材库修复

- 重做插件工具栏面板和主页作品页：粘贴框固定在底部，本页媒体显示类型、时长、大小和来源，设置收进齿轮菜单，清空前再确认一次。
- 下载文件名去掉浏览器拒绝的字符（`~`、不可见字符、半个 emoji、开头的点）；分享短链先跳转再识别作品；X 与 Instagram 的多项内容按顺序全部下载，TikTok 图文按图片下载。
- 慢速下载不再误报超时；下载回执保留最近 500 条，未入库的不删，已入库的按需核对。
- 信息流、登录页和错误页不再猜测发布时间；相对时间在显示和导出时重新计算。
- 小红书链接保留分享参数；TikTok 主页批量下载改用与单条下载相同的网页会话。这两项尚未在真实账号上验证。
- 移出素材库的作品不再被插件重新入库；「全部暂停」包含等待自动重试的任务，重试倒计时按秒更新。
- 素材包可替换旧文件，支持超过 4 GiB 的视频；查重和找回素材跳过没有权限的文件，不再把同一帖子的不同图片或视频分 P 当成重复。

## 0.8.1 · 七平台作品面板与作者资料

- 网页右下角的提示框改成可拖动、可收起的作品面板：当前登录账号、封面、文案、发布时间、播放 / 点赞 / 评论、作者资料，以及最近采集和下载；七个平台各用自己的主色，跟随网页深浅色。
- TikTok、抖音、快手、小红书、X 的作品列表显示发布时间；播放量准确时显示每小时速度。X 帖子显示作者的粉丝、关注、加入时间、地区、链接和简介。
- Instagram 主页、信息流和 Reels 页自动补读缺少的播放量与发布时间：每页只读一次、逐个进行，被限流或要求登录时停止。补读前用作品编号估算的日期带「~」，不写进采集库。
- 同一作品只标一次，标签不再盖住用户名；图片帖不再提示「播放量未提供」。
- 解码抖音网页数据，可以读到点赞和评论。
- 登录账号只在当前网页显示，不保存、不发送。除 Instagram 公开主页外，各平台的登录页面尚未实测；Facebook 不显示作者资料，快手、小红书的作品页通常不带粉丝数。

## 0.8.2 · 信息流里的作者分析，以及限流时也能下载

- Instagram、Facebook、X 的帖子直接显示作者的粉丝、关注、平时播放、互动率、更新频率，以及这条是平时的几倍。Facebook 读作者公开的「视频」页，不带登录信息；私人账号没有数据，互动率只算点赞。
- 面板跟着 Instagram、Facebook 首页正在看的帖子切换，可以直接下载；没有作品时显示登录账号或正在看的主页。可以在面板设置里关掉首页和主页上的显示。
- Instagram 一次只发一个请求，间隔至少 1 秒；被限流后暂停 5 到 60 分钟，刷新和其他标签页一起等。首页帖子的下载使用页面已有的地址，限流时也能下。图片封面显示点赞和评论。
- TikTok 封面不再塌掉和闪烁；封面标签去掉毛玻璃效果，长列表下滑不再黑屏。
- 小红书可以读到登录账号；粉丝数打开一次自己的主页后显示，只存在本机。视频先用网站返回的通用格式，被拒绝时改用页面或播放器里的地址。
- 抖音的 0 粉丝当作没有提供；见过的粉丝数保留 7 天、播放量保留 1 天，只存在本机。
- 文件收完但浏览器还没报告完成时，进度不再停在 99%。其他下载类插件抢着命名时会重新提交文件名，但浏览器只采用最后安装或更新的插件，不保证每次有效。
- 已在真实账号上确认：Instagram 登录后的视频播放量、小红书登录账号和作品下载。其余登录后的功能只用模拟页面测过；Windows / Linux 没有检查。
- TikTok、抖音、快手的首页和个人主页也显示面板；下载途中滑走不再丢进度；Facebook 博主数据超时后自动重试，不再当成没有数据；封面标签在各种版式下都贴在左上角。

## 0.9.0 · 从原版 Captae 0.4.0 / 0.5.0 移植

- 修复（原版 19f42ed、8fa7f44、54e571b、59f3f1f、dfb1f09、9bea488）：B 站完整下载按 8 MB 分块请求；直链下到一半退出后接着写原来的文件；同名的两个下载不再写同一个文件；X 引用帖「做成图片」不再做成被引用的那条；中日韩字幕烧录时指定系统字体；旧版系统 Python 能下载语音识别模型。
- 新功能（原版 a3ea920、9da81f1、1d6b00a）：「只下一段」（输入框「+」、命令行 `--section`、AI 助手 `start` / `end`）；粘贴分享文案时自动取出链接，几条一起下，素材库里已有时提示，链接带时间点时可以只下那一段，下完可以直接生成字幕。
- 原版全选旧链接再粘贴分享文案时会接在后面，这里改成替换。
- 第二批（原版 0.5.0）：订阅、小红书 / 抖音图集和实况照片、搜台词并剪出那句、拖进来和复制文件、双语字幕、显卡编码、在浏览器里登录、更新说明、AI 助手提示词模板，以及 X 图片卡片（最多 20 张，按钮放进帖子操作栏）。
- 没有移植微信视频号：它要借用户的腾讯元宝账号解析，原版说明有账号被封过。
- aria2c 仍用原来的打包方式（带 OpenSSL 模块），没有换成原版从源码编译的版本，所以附带的 aria2c 还是要求 macOS 26。
- Instagram 主页的作品直接显示准确发布时间：随滚动读取作者的作品列表（每次 33 条），不再逐个作品去读；打开作品的弹窗时，信息条放在右侧作者名字下面，不再压在暗背景上。

## 0.9.1

- Instagram 封面还没读到准确时间时，直接显示按作品编号估算的日期和时分（带 `~`），不再只有日期；停在上面会说明是估算，被限制读取时写明几点以后换成准确时间。

## 0.9.2

- Instagram、Facebook、TikTok、抖音、快手、小红书、X：视频上和网站操作栏里不再放「下载」「发给 AI」，都从右下角面板走，清晰度、只要声音、封面图、字幕在下载按钮旁边的小箭头里。关掉面板后按钮回来；Facebook 公共主页和小组里保留按钮。
- 点开作品后，视频左侧重复的信息不再显示，只留右侧那一处。面板在首页也认 X 的图片帖。
- 工具栏面板重新排版：采集库、下载记录按窗口宽度调整，记录写明失败原因，可以逐条删除；清空前核对列表有没有变。
- 批量下载页可以搜索、整行点选、按住 Shift 连选、只选失败的，下载中可以停止；失败写明原因。
- 下载卡片显示真实进度、失败原因和「再试一次」（被限流时不给），可以在文件夹中显示；浏览器里暂停的下载不再算失败。
- 插件的面板、工具栏面板和提示补齐 8 种语言。
- 以上用模拟网页测过，登录后的真实网页没有逐一测。

## 0.9.3

- 客户端没开时，下载按钮旁边的小箭头菜单也能「用浏览器下载」（抖音、快手、小红书、TikTok、Instagram、Facebook、X）。原来网页里没带视频地址时只能交给客户端，Facebook 上最常见。
- 从这个菜单下载的作品，读得到作品标题时用标题当文件名，不再用网页标题。
- 桌面端「浏览器插件」页去掉「视频上多两个按钮」这句过时的说明。
- 以上用模拟网页测过，登录后的真实网页没有测。

## 0.9.4

- 下载途中扩展的后台被浏览器停掉时，不再误报「下载失败」：接着跟原来那个下载，还没开始的自动重来一次；后台完全没反应时，Instagram 这类网页自己能取到的视频由网页保存。下载按钮、小箭头菜单、批量下载都一样。
- 下载失败写明真正的原因（服务器拒绝、网络断开、磁盘满……），不再只说「请重试」。
- 客户端读不到 Instagram、Facebook、X、抖音、快手、小红书的单条作品（多半是要登录）时，扩展连着就交给它用浏览器里的登录状态下载，下好照样进素材库。原来只有 TikTok 这样。只要声音、截一段、转格式、指定了保存位置的任务不转。
- macOS 上读不到浏览器登录信息时，说明可能是系统没允许，不再只说浏览器没装。
- 以上用模拟网页和单元测试测过，登录后的真实网页没有测。

## 0.9.5

- 客户端下载前向浏览器扩展要这个网站的登录状态，用浏览器里已经登录的账号下载，不用再在客户端里登录。粘贴的链接、AI 助手提交的任务、指定了保存位置或格式的任务都一样（0.9.4 只把没指定这些的任务转给扩展）。YouTube 仍然只在要求登录时才带。
- 几个浏览器都装了扩展时，用登录着的那一个；扩展面板里关了「带上这个网站的登录状态」的网站不带。
- 扩展连着时，「要登录」的失败给「重试」，不再弹客户端的登录窗口；没连着时登录按钮还在。
- 登录信息只在本机从扩展传给客户端，不写进下载记录，用完就丢。
- 以上用单元测试和测试浏览器测过，登录后的真实网页没有测。

## 0.9.6

- 新图标「追光小星」：紫底上一颗拖着光尾往下落的星星。应用、浏览器扩展、界面里的标志和项目网页一起换；macOS 图标主体改成标准的 824×824，和系统图标一样大。图标文件由 `scripts/gen-icons.py` 生成。手机端没换。
- 安装窗口换成同一套紫色；背景图重新和 `apps/desktop/src/dmg-background/` 的源码对上，`scripts/render-dmg-background.sh` 适配新版 Chrome。
