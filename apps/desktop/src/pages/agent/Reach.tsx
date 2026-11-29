// Optional local Agent-Reach: source text stays text, never executable HTML.
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { TextField } from "@/components/ui/text-field";
import { N_, t, type Key } from "@/i18n";
import { errText, invoke, openUrl } from "@/lib/bridge";
import { notify } from "@/lib/notify";
import { reachItems, type ReachChannel as Channel, type ReachStatus as Status, type ReachResult as Result } from "@/lib/reach";
import { reachFailure } from "./reach-feedback";
import { ReachResults } from "./ReachResults";
import "./reach.css";

const LABELS: Record<string, Key> = { search: N_("搜索"), read: N_("读取"), comments: N_("评论"), subtitle: N_("字幕") };
const AUTO: Channel = { name: "auto", description: "", actions: [{ name: "read", params: [{ name: "target", type: "str", required: true }] }] };
const HEALTH: Record<string, Key> = { ready: N_("可用"), ok: N_("可用"), unverified: N_("尚未验证"), not_added: N_("未启用"), need_setup: N_("待配置"), need_login: N_("需要登录") };
const GUIDE = "https://github.com/Panniantong/Agent-Reach#快速上手";
export function Reach() {
  const id = useId();
  const [status, setStatus] = useState<Status | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [channelName, setChannelName] = useState("auto");
  const [actionName, setActionName] = useState("read");
  const [input, setInput] = useState("");
  const [limit, setLimit] = useState("5");
  const [language, setLanguage] = useState("zh,en");
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const live = useRef(0);
  const submitting = useRef(false);
  const channels = [AUTO, ...(status?.channels ?? []).filter(c => c.actions.some(a => LABELS[a.name]))];
  const channel = channels.find(c => c.name === channelName) ?? AUTO;
  const actions = channel.actions.filter(a => LABELS[a.name]);
  const action = actions.find(a => a.name === actionName) ?? actions[0];
  const primary = action?.params.find(p => p.required);
  const items = reachItems(result);
  async function check(generation = live.current) {
    setChecking(true);
    try { const value = await invoke<Status>("internet_status"); if (generation === live.current) { setStatus(value); setError(""); } }
    catch (e) { if (generation === live.current) setError(errText(e)); }
    finally { if (generation === live.current) setChecking(false); }
  }
  useEffect(() => { const generation = ++live.current; void check(generation); return () => { ++live.current; }; }, []);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); if (submitting.current || !action) return;
    submitting.current = true; const generation = live.current;
    setBusy(true); setError(""); setResult(null);
    const params: Record<string, string | number> = {};
    if (primary) params[primary.name] = input.trim();
    if (action.params.some(p => p.name === "limit")) params.limit = Number(limit);
    if (action.params.some(p => p.name === "lang")) params.lang = language.trim();
    try { const r = await invoke<Result>("internet_query", { query: { channel: channel.name, action: action.name, params } }); if (generation === live.current) setResult(r); }
    catch (e) { if (generation === live.current) setError(errText(e)); }
    finally { submitting.current = false; if (generation === live.current) setBusy(false); }
  }
  const open = (url: string) => { void openUrl(url).catch(e => notify(t("没有打开网页"), errText(e))); };
  return <section className="cp-sec cp-reach" aria-labelledby={`${id}-title`}>
    <div className="cp-sec-h"><h2 id={`${id}-title`}>{t("联网采集")}</h2><p>{t("通过 Agent-Reach 搜索帖子、读取正文、评论和字幕。")}</p></div>
    <div className="cp-pane cp-reach-pane">
      <div className="cp-reach-status"><span>{!status ? "Agent-Reach" : status.installed ? `Agent-Reach ${status.version ?? ""}` : t("尚未安装 Agent-Reach")}</span><span className="cp-reach-actions">
        <Button type="button" variant="ghost" size="sm" loading={checking} onClick={() => void check()}>{t("刷新状态")}</Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => open(GUIDE)}>{t("配置说明")}</Button>
      </span></div>
      {checking && !status ? <p role="status">{t("正在检查…")}</p> : status?.installed ? <>
        <search><form action="#" method="get" onSubmit={submit} aria-labelledby={`${id}-title`}>
          <fieldset disabled={busy} className="cp-reach-fields"><legend className="sr-only">{t("联网采集")}</legend>
            <div className="cp-reach-pair">
              <Select label={t("渠道")} name="channel" value={channel.name} options={channels.map(c => ({ value: c.name, label: c.name === "auto" ? t("自动识别链接") : c.description || c.name }))} onChange={name => { setChannelName(name); setActionName(name === "auto" ? "read" : "search"); setResult(null); }} />
              <Select label={t("操作")} name="action" value={action?.name} options={actions.map(a => ({ value: a.name, label: t(LABELS[a.name]) }))} onChange={name => { setActionName(name); setResult(null); }} />
            </div>
            {primary && <TextField label={channel.name === "auto" ? t("网页链接") : action?.name === "search" ? t("搜索关键词") : t("关键词或链接")} name="target" type={channel.name === "auto" ? "url" : "text"} value={input} onChange={e => setInput(e.target.value)} required maxLength={4096} spellCheck={false} autoCapitalize="none" autoCorrect="off" enterKeyHint="search" />}
            <div className="cp-reach-pair">
              {action?.params.some(p => p.name === "limit") && <Select label={t("结果数量")} name="limit" value={limit} options={[5,10,20].map(n => ({ value: String(n), label: String(n) }))} onChange={setLimit} />}
              {action?.params.some(p => p.name === "lang") && <TextField label={t("字幕语言")} name="language" value={language} onChange={e => setLanguage(e.target.value)} required maxLength={100} />}
            </div>
            <Button type="submit" size="sm" className="cp-pill" loading={busy}>{t("开始查询")}</Button>
          </fieldset>
        </form></search>
        <details className="cp-reach-health"><summary>{t("渠道状态")}</summary><p className="cp-sec-note">{t("尚未验证表示尚未完成渠道检测；未启用表示需要先配置该平台。")}</p><ul>{(status.health ?? []).map(h => <li key={h.channel}><span>{h.channel}</span><span>{HEALTH[h.status] ? t(HEALTH[h.status]) : h.status}</span></li>)}</ul></details>
      </> : status && <p>{t("先按配置说明安装，再回来检查渠道。")}</p>}
      <div role="status" aria-live="polite" aria-atomic="true" className="cp-reach-note">{busy ? t("正在读取…") : error || (result?.ok === false ? reachFailure(result) : result ? t("已读取{n}项", { n: items.length }) : t("选择一个渠道，搜索内容或粘贴链接读取。"))}</div>
      {result?.ok === false && result.error?.message && <p className="cp-sec-note">{result.error.message}</p>}
      <ReachResults items={items} />
    </div>
  </section>;
}
