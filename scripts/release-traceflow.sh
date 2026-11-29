#!/usr/bin/env bash
# Build, sign and publish a new TraceFlow macOS release from this machine.
# Never upload keys/. Bump all package versions, commit and push before running.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
REPO=Bow9Chaoqun/TraceFlow
VER="$(plutil -extract version raw -o - apps/desktop/src-tauri/tauri.conf.json)"
TAG="${1:-v$VER}"
[[ -z "$(git status --porcelain)" ]] || { echo 'Commit the release changes first.' >&2; exit 1; }
[[ -f keys/updater.key ]] || { echo 'Missing local keys/updater.key; do not generate a replacement for an existing release channel.' >&2; exit 1; }
if gh release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then
  echo "Release $TAG already exists; publish a new version instead of replacing a published update." >&2; exit 1
fi
# An explicitly empty password supports the protected local, unencrypted fork key.
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD-}"
CAPTAE_SIGN_IDENTITY="${CAPTAE_SIGN_IDENTITY:--}" scripts/build-release.sh
ARCH="$(uname -m)"; [[ "$ARCH" == arm64 ]] && ARCH=aarch64
DMG="target/release/bundle/dmg/TraceFlow_${VER}_${ARCH}.dmg"
PKG="target/release/bundle/updater/TraceFlow_${VER}_${ARCH}.app.tar.gz"
OUT="target/release/traceflow-$VER"; mkdir -p "$OUT"
python3 - "$VER" "$TAG" "$REPO" "$PKG" "$OUT" <<'PY'
import datetime,json,pathlib,sys,hashlib
ver,tag,repo,pkg,out=sys.argv[1:];p=pathlib.Path(pkg);d=pathlib.Path(out)
entry={'url':f'https://github.com/{repo}/releases/download/{tag}/{p.name}','signature':pathlib.Path(pkg+'.sig').read_text().strip()}
manifest={'version':ver,'notes':'TraceFlow release '+ver,'pub_date':datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00','Z'),'platforms':{'darwin-aarch64-app':entry}}
(d/'latest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
PY
NOTES="$OUT/release-notes.md"
cat > "$NOTES" <<TXT
溯光 TraceFlow $VER

- 统一扩展工作台：当前作品时间、下载、解析、采集库和下载记录，支持 CSV 和批量下载。
- 扩展优先独立完成浏览器下载；转码/合并按需启动本机后台，无需预先打开应用。
- TikTok 浏览器接力下载；普通 HTTP 403 不再直接断言为验证码。下载完成后登记原文件，离线记录在应用打开后补入库，删除本地文件后标记缺失。
- AI 助手默认 Codex；内置 AI 支持本机已登录的 Codex，以及自行配置的 OpenAI API。
- 独立图标、名称和本仓库签名更新源；保留 Captae 上游署名和 AGPL 许可证。

适用于 Apple Silicon macOS。本包为本地签名，未经过 Apple 公证。真实登录、验证码和私密内容限制仍然有效。部分站点功能完成了源码移植和自动化测试，尚未全部逐站实测。详见仓库 FORK_CHANGES.md。

以后在应用设置里点“检查更新”即可安装本仓库发布的新版本。更新签名私钥仅保留在本机，不上传 GitHub。
TXT
shasum -a 256 "$DMG" "$PKG" "$PKG.sig" "$OUT/latest.json" > "$OUT/SHA256SUMS.txt"
HEAD="$(git rev-parse HEAD)"
gh release create "$TAG" --repo "$REPO" --target "$HEAD" --draft --title "溯光 TraceFlow $VER" --notes-file "$NOTES" "$DMG" "$PKG" "$PKG.sig" "$OUT/latest.json" "$OUT/SHA256SUMS.txt"
gh release edit "$TAG" --repo "$REPO" --draft=false --latest
echo "Published https://github.com/$REPO/releases/tag/$TAG"
