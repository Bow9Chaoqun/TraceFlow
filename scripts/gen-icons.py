#!/usr/bin/env python3
"""从一份画法生成全套图标：应用（macOS / Windows / Linux）、浏览器插件、项目网页。

图形是「追光小星」：拖着光尾往下落的星星，紫色底（docs/design/README.md 第 6 节）。改图形就改这个文件，再运行：
    python3 scripts/gen-icons.py
要 macOS（iconutil）、Pillow、Playwright 的 Chromium。界面里的标志是同一个图形的平涂版，手写在
apps/desktop/src/parts/index.tsx（CaptaeLogo）和 extension/lib/kit.js（logo），改了图形要一起改。

画布 1024。macOS 的图标主体是 824×824、四边各留 100；Windows、浏览器工具栏的小图标不留边。
三种细节：64 像素以上全画；24–63 去掉腮红、脸放大；再小只留星星和一条光尾。
"""
import io
import math
import pathlib
import subprocess
import tempfile

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
APP = ROOT / "apps/desktop/src-tauri/icons"
EXT = ROOT / "extension/icons"
INK = "#3b2159"


def plate(a=100, b=924, r=186):
    """macOS 的连续圆角：比普通圆角早一点开始弯"""
    k, m = 1.28 * r, .38 * r
    return (f"M{a+k:g} {a}H{b-k:g}C{b-m:g} {a} {b} {a+m:g} {b} {a+k:g}V{b-k:g}C{b} {b-m:g} {b-m:g} {b} {b-k:g} {b}"
            f"H{a+k:g}C{a+m:g} {b} {a} {b-m:g} {a} {b-k:g}V{a+k:g}C{a} {a+m:g} {a+m:g} {a} {a+k:g} {a}Z")


def star(cx, cy, big, small, rot):
    pts = []
    for i in range(10):
        r, t = (small if i % 2 else big), math.radians(rot + 36 * i)
        pts.append(f"{cx + r * math.sin(t):.1f},{cy - r * math.cos(t):.1f}")
    return " ".join(pts)


def face(x, y, s, gap, blush):
    out = []
    for d in (-1, 1):
        ex = x + d * gap * s
        out.append(f'<ellipse cx="{ex:.0f}" cy="{y}" rx="{23*s:.0f}" ry="{31*s:.0f}" fill="{INK}"/><circle cx="{ex+8*s:.0f}" cy="{y-12*s:.0f}" r="{8.5*s:.1f}" fill="#fff"/>')
        if blush:
            out.append(f'<ellipse cx="{x+d*(gap+52)*s:.0f}" cy="{y+44*s:.0f}" rx="{25*s:.0f}" ry="{15*s:.0f}" fill="#ff7f8f" opacity=".75"/>')
    out.append(f'<path d="M{x-27*s:.0f} {y+38*s:.0f}q{27*s:.0f} {32*s:.0f} {54*s:.0f} 0" fill="none" stroke="{INK}" stroke-width="{13*s:.0f}" stroke-linecap="round"/>')
    return "".join(out)


def tail(x1, y1, x2, y2, w, o=1):
    return f'<path d="M{x1} {y1}L{x2} {y2}" stroke="url(#t)" stroke-width="{w}" stroke-linecap="round" opacity="{o}"/>'


def body(level):
    if level == "large":
        cx, cy, geo = 458, 590, (212, 128, 92)
        tails = tail(470, 500, 760, 210, 120) + tail(560, 590, 850, 300, 100, .95) + tail(400, 440, 600, 240, 64, .7)
        f = face(458, 580, 1.12, 60, True)
    elif level == "medium":
        cx, cy, geo = 466, 578, (232, 142, 104)
        tails = tail(480, 480, 770, 190, 150) + tail(590, 590, 870, 310, 120, .95)
        f = face(466, 566, 1.42, 58, False)
    else:
        cx, cy, geo = 474, 570, (244, 150, 116)
        tails = tail(540, 500, 830, 210, 250)
        f = ""  # 16 像素时眼睛只剩一两个像素，不画
    s = f'<polygon points="{star(cx, cy, geo[0], geo[1], -14)}" fill="url(#y)" stroke="url(#y)" stroke-width="{geo[2]}" stroke-linejoin="round"/>'
    lift = ' filter="url(#lift)"' if level == "large" else ""
    return f'{tails}<g{lift}>{s}</g><g transform="rotate(-10 {cx} {cy})">{f}</g>'


def svg(level="large", bleed=False):
    """bleed：不留边（Windows、工具栏小图标），也不画底板的投影"""
    box = "100 100 824 824" if bleed else "0 0 1024 1024"
    shadow = "" if bleed or level != "large" else ' filter="url(#plate)"'
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="{box}"><defs>
<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7b5cff"/><stop offset="1" stop-color="#3a22b8"/></linearGradient>
<linearGradient id="edge" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset=".35" stop-color="#fff" stop-opacity="0"/></linearGradient>
<linearGradient id="t" gradientUnits="userSpaceOnUse" x1="470" y1="580" x2="850" y2="200"><stop offset="0" stop-color="#ffe27a"/><stop offset=".55" stop-color="#ff9ec4" stop-opacity=".8"/><stop offset="1" stop-color="#b9a2ff" stop-opacity="0"/></linearGradient>
<linearGradient id="y" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe680"/><stop offset="1" stop-color="#ffb52e"/></linearGradient>
<clipPath id="sq"><path d="{plate()}"/></clipPath>
<filter id="plate" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="10" stdDeviation="11" flood-color="#000" flood-opacity=".28"/></filter>
<filter id="lift" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="16" stdDeviation="16" flood-color="#1a0f5c" flood-opacity=".38"/></filter>
</defs>
<path d="{plate()}" fill="url(#bg)"{shadow}/><g clip-path="url(#sq)">{body(level)}</g>
<path d="{plate()}" fill="none" stroke="url(#edge)" stroke-width="6" clip-path="url(#sq)"/></svg>
'''


def level_of(px):
    return "large" if px >= 64 else "medium" if px >= 24 else "small"


def main():
    with sync_playwright() as p:
        b = p.chromium.launch(channel="chromium")
        pg = b.new_page(viewport=dict(width=1024, height=1024))
        cache = {}

        def px(size, bleed=False):
            key = (level_of(size), bleed)
            if key not in cache:
                pg.set_content("<style>*{margin:0}body{background:transparent}</style>" + svg(*key))
                cache[key] = Image.open(io.BytesIO(pg.screenshot(omit_background=True))).convert("RGBA")
            im = cache[key]
            return im if size == 1024 else im.resize((size, size), Image.LANCZOS)

        for name, size in (("32x32", 32), ("128x128", 128), ("128x128@2x", 256), ("icon", 512), ("icon-512", 512)):
            px(size).save(APP / f"{name}.png", optimize=True)
        sizes = [16, 24, 32, 48, 64, 256]
        ims = [px(s, True) for s in sizes]
        ims[-1].save(APP / "icon.ico", sizes=[(s, s) for s in sizes], append_images=ims[:-1])
        with tempfile.TemporaryDirectory() as d:
            d = pathlib.Path(d) / "icon.iconset"
            d.mkdir()
            for s in (16, 32, 128, 256, 512):
                px(s).save(d / f"icon_{s}x{s}.png")
                px(s * 2).save(d / f"icon_{s}x{s}@2x.png")
            subprocess.run(["iconutil", "-c", "icns", str(d), "-o", str(APP / "icon.icns")], check=True)
        for s in (16, 32, 48):
            px(s, True).save(EXT / f"{s}.png", optimize=True)
        px(128).save(EXT / "128.png", optimize=True)
        px(48, True).save(ROOT / "extension/tracecut/icons/icon-48.png", optimize=True)
        b.close()
    (APP / "source.svg").write_text(svg())
    (ROOT / "apps/desktop/src/site/public/favicon.svg").write_text(svg("medium", True))


if __name__ == "__main__":
    main()
