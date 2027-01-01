// 浏览器插件连着没有：连着时下载直接用浏览器里的登录状态（crates/captae-core/src/browser_login.rs），
// 「要登录」的失败不再让人在 Captae 里登录，改成重试。有界面在用时每 15 秒看一次。
import { useSyncExternalStore } from "react";
import { invoke } from "@/lib/bridge";

let on = false;
let timer: ReturnType<typeof setInterval> | undefined;
const subs = new Set<() => void>();

function load() {
  invoke<{ connected?: boolean }>("extension_status")
    .then((s) => !!s?.connected)
    .catch(() => false)
    .then((next) => {
      if (next === on) return;
      on = next;
      subs.forEach((f) => f());
    });
}

function subscribe(f: () => void) {
  subs.add(f);
  if (!timer) {
    load();
    timer = setInterval(() => !document.hidden && load(), 15_000);
  }
  return () => {
    subs.delete(f);
    if (!subs.size) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

export const useExtOn = () => useSyncExternalStore(subscribe, () => on);
