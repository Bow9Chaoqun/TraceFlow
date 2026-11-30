// Optional local Agent-Reach: source text stays text, never executable HTML.
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { N_, t, type Key } from "@/i18n";
import { errText, invoke, openUrl } from "@/lib/bridge";
import { notify } from "@/lib/notify";
import { type ReachStatus as Status } from "@/lib/reach";
import "./reach.css";

const HEALTH: Record<string, Key> = { ready: N_("可用"), ok: N_("可用"), unverified: N_("尚未验证"), not_added: N_("未启用"), need_setup: N_("待配置"), need_login: N_("需要登录") };
const GUIDE = "https://github.com/Panniantong/Agent-Reach#快速上手";
export function Reach() {
  const id = useId();
  const [status, setStatus] = useState<Status | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const live = useRef(0);
  async function check(generation = live.current) {
    setChecking(true);
    try { const value = await invoke<Status>("internet_status"); if (generation === live.current) { setStatus(value); setError(""); } }
    catch (e) { if (generation === live.current) setError(errText(e)); }
    finally { if (generation === live.current) setChecking(false); }
  }
  useEffect(() => { const generation = ++live.current; void check(generation); return () => { ++live.current; }; }, []);
  const open = (url: string) => { void openUrl(url).catch(e => notify(t("没有打开网页"), errText(e))); };
  return <section className="cp-sec cp-reach" aria-labelledby={`${id}-title`}>
    <div className="cp-sec-h"><h2 id={`${id}-title`}>{t("联网采集")}</h2><p>{t("通过 Agent-Reach 搜索帖子、读取正文、评论和字幕。")}</p></div>
    <div className="cp-pane cp-reach-pane">
      <div className="cp-reach-status"><span>{!status ? "Agent-Reach" : status.installed ? `Agent-Reach ${status.version ?? ""}` : t("尚未安装 Agent-Reach")}</span><span className="cp-reach-actions">
        <Button type="button" variant="ghost" size="sm" loading={checking} onClick={() => void check()}>{t("刷新状态")}</Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => open(GUIDE)}>{t("配置说明")}</Button>
      </span></div>
      {checking && !status ? <p role="status">{t("正在检查…")}</p> : status?.installed ? <>
        <details open className="cp-reach-health"><summary>{t("渠道状态")}</summary><p className="cp-sec-note">{t("尚未验证表示尚未完成渠道检测；未启用表示需要先配置该平台。")}</p><ul>{(status.health ?? []).map(h => <li key={h.channel}><span>{h.channel}</span><span>{HEALTH[h.status] ? t(HEALTH[h.status]) : h.status}</span></li>)}</ul></details>
      </> : status && <p>{t("先按配置说明安装，再回来检查渠道。")}</p>}
      {error && <p role="status" className="cp-reach-note">{error}</p>}
    </div>
  </section>;
}
