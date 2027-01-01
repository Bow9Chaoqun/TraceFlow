// 安装包（dmg）窗口的背景图：在访达里打开 dmg 时看到的那一页。
// 这一页不进程序：scripts/render-dmg-background.sh 用无界面 Chrome 把它截成 apps/desktop/src-tauri/dmg/background.png（1 倍）和 background@2x.png，
// 打包时 dmgbuild 把两张合成一张带高清版的 TIFF 放进 dmg。字和箭头图标和界面是同一套（theme.css、Hugeicons）。
// Captae 和 Applications（指向「应用程序」文件夹的快捷方式）两个图标、下面的名字是访达自己画的，位置写在 src-tauri/dmg/layout.json：这一页和 dmg/settings.py 读同一份，底板和箭头才对得上。
// 安装包窗口只有一种语言，用英文（docs/I18N.md 第 1 节），所以这一页的字不走翻译。
// 设计区（.dmg）是标题栏下面的内容区；截图比它高出 titleBar，多出的一截在最下面（为什么见 dmg/settings.py）。
// 窗口有背景图时，访达在深色模式下也按浅色画图标的名字（深色字），所以背景只做浅色这一版。
//
// 版式：浅紫底上一块深一点的圆角底板，两个图标和箭头在底板上，上面是一句话。颜色取自应用图标（追光小星，scripts/gen-icons.py）的紫。
import { StrictMode, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { ArrowRight02Icon } from "@hugeicons/core-free-icons";
import "@/theme.css";
import "./dmg.css";
import { Icon } from "@/parts";
import layout from "../../src-tauri/dmg/layout.json";

function DmgBackground() {
  const { window: win, titleBar, iconSize, app, applications, dock } = layout;
  const vars = {
    "--w": `${win.width}px`,
    "--h": `${win.height}px`,
    "--bleed": `${titleBar}px`,
    "--icon-y": `${app.y}px`,
    "--arrow-x": `${(app.x + applications.x) / 2}px`,
    "--icon": `${iconSize}px`,
    "--dock-x": `${dock.x}px`,
    "--dock-y": `${dock.y}px`,
    "--dock-w": `${dock.width}px`,
    "--dock-h": `${dock.height}px`,
  } as CSSProperties;
  return (
    <div className="dmg" style={vars}>
      <header className="dmg-head">
        <h1>Drag TraceFlow to Applications</h1>
        <p>Your local media workspace</p>
      </header>
      <div className="dmg-dock" />
      <div className="dmg-arrow">
        <Icon icon={ArrowRight02Icon} size={52} stroke={2.2} />
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <DmgBackground />
  </StrictMode>,
);
