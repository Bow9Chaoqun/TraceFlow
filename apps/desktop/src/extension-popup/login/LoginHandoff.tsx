// 「在浏览器里登录」的过渡页（插件里的标签页 popup/login.html#<令牌>）：Captae 的登录窗口里点「在浏览器里登录」，Captae 用这家浏览器打开它。
// 拿令牌问插件后台（login-begin → 宿主 → Captae），后台记下「正在等登录」以后，这一页跳到这个网站的登录页；
// 用户在这里登录（通行密钥、浏览器里存的密码都能用），后台把这个网站的 cookies 交给 Captae（extension/background.js「在浏览器里登录」一节）。
// 令牌对不上（这一次已经结束、Captae 关了）：说明回 Captae 再点一次。只停留一下就跳走，不加动画（docs/MOTION.md 配方 g）
import { useEffect, useState } from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/i18n";
import { CaptaeLogo } from "@/parts";
import { send } from "../bridge";
import type { PopupError } from "../model";

type Begun = { url: string; name: string };

export function LoginHandoff() {
  const [err, setErr] = useState<PopupError | null>(null);
  useEffect(() => {
    const token = location.hash.slice(1);
    send<Begun>({ t: "login-begin", token })
      .then((r) => location.replace(r.url))
      .catch((e: PopupError) => setErr(e));
  }, []);

  if (!err)
    return (
      <div className="lh">
        <EmptyState bare icon={<Spinner size={20} />} title={t("正在打开登录页…")} />
      </div>
    );
  // Captae 关了也算这一次结束了：令牌是那一次的 Captae 生成的
  const gone = err.code === "LOGIN_GONE" || err.code === "APP_NOT_RUNNING";
  // 宿主层面的失败（HOST_MISSING、TIMEOUT……）错误上只有代码，不给人看；Captae 回的说法（已经按界面语言写好）照原样显示
  const said = err.message && !/^[A-Z_]+$/.test(err.message) ? err.message : null;
  return (
    <div className="lh">
      <EmptyState
        bare
        icon={<CaptaeLogo size={36} />}
        title={gone ? t("这次登录已经结束") : t("没能连上 Captae")}
        text={!gone && said ? said : t("回到 Captae，在登录窗口里再点一次「在浏览器里登录」。")}
      />
    </div>
  );
}
