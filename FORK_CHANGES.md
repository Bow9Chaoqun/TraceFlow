# Captae 0.3.1 — TraceCut integration fork

Based on [Captae v0.3.0](https://github.com/sol1560/Captae/tree/v0.3.0), under the original AGPL-3.0-or-later license.

## Changes

- TikTok's in-page download button can read the current video's player/rehydration media in the browser session, following the approach in the user-supplied TraceCut 2.0.3 extension. It does not re-request the TikTok work page through yt-dlp when usable browser media is available.
- The browser sends the actual MP4 in bounded chunks through the existing native messaging bridge. Captae checks the source host, MP4 header, decoded video track and duration, then adds it to the regular video library. Existing files are never overwritten.
- A plain non-YouTube HTTP 403 is reported as a rejected extractor request, rather than asserted to be a CAPTCHA. Existing YouTube 403/token retry behavior remains unchanged. Explicit CAPTCHA/bot challenges still keep their verification handling. No CAPTCHA solver, challenge bypass, proxy rotation or third-party parsing service was added.
- A new editable SVG icon and matching macOS, Windows and browser-extension icon assets distinguish this fork.
- Upstream automatic application update endpoints are disabled in this fork, so a later official release cannot silently replace these modifications. App updates are manual; yt-dlp's own update system is unchanged.

## TraceCut 2.0.3 workspace

The user-supplied extension is included under `extension/tracecut/`. It runs inside Captae's single MV3 extension, not as a second installed extension. Open it using **TraceCut** in the toolbar popup, or the TraceCut context-menu item. The workspace keeps the originating tab for current-page detection.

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
| Original update endpoint | Replaced by Captae fork's manual app/extension updates | No TraceCut localhost service dependency |

When Captae's native extractor reports verification/login/unsupported errors on these sites, its menu now also offers a **TraceCut** browser download attempt. Errors remain visible if the platform actually denies access. TraceCut downloads use the browser's normal Downloads folder; the TikTok in-player Captae MP4 path additionally imports into Captae's library. Existing TraceCut extension history lives in its own extension profile and is not automatically migrated into Captae's new storage.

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

Core unit tests: 286 passed, including the expanded seven-platform plain-403/challenge regression and updated HLS rejection classification. Local real-FFmpeg download/conversion fixture: passed. Extension tests: 16 passed (including module protocol separation and share-page download completion). Frontend production, mock and popup builds passed. Strict translation checks passed for Captae's eight languages; imported TraceCut UI retains its original Chinese language. Windows compilation could not run because the GNU Windows Rust target is absent; Linux Docker checks could not run because the local daemon is stopped. macOS release bundle checks and final installation status must be confirmed separately.

## Packaging regression

The first local-signed release check exposed a Python framework packaging failure: Tauri dereferenced `_internal/Python` into a standalone file with the same SHA-256 as the source binary, but `codesign -vv` rejected its missing framework Info.plist context. The original source symlink verified successfully. The release script now restores the validated yt-dlp directory using `ditto` before sealing the app, preserving the original framework links and signatures.
