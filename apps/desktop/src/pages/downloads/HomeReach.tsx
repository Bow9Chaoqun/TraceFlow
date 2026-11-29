import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { N_, t, type Key } from "@/i18n";
import { invoke, errText } from "@/lib/bridge";
import { go } from "@/lib/route";
import { homeReachRequest, inputUrl, reachItems, type ReachStatus, type ReachResult } from "@/lib/reach";
import { reachFailure } from "@/pages/agent/reach-feedback";
import { ReachResults } from "@/pages/agent/ReachResults";
import "./home-reach.css";
const ACTIONS:Record<string,Key>={auto:N_("自动判断"),search:N_("搜索"),read:N_("读取"),comments:N_("评论"),subtitle:N_("字幕")};
export function HomeReach({value,onChange,inputRef}:{value:string;onChange:(value:string)=>void;inputRef:RefObject<HTMLInputElement|null>}) {
  const id=useId();
  const [status,setStatus]=useState<ReachStatus|null>(null),[checking,setChecking]=useState(true);
  const [channelName,setChannelName]=useState("youtube"),[operation,setOperation]=useState("auto");
  const [busy,setBusy]=useState(false),[result,setResult]=useState<ReachResult|null>(null),[error,setError]=useState("");
  const [visible,setVisible]=useState(false),[searched,setSearched]=useState("");
  const live=useRef(0),pending=useRef(false);
  const channels=(status?.channels??[]).filter(c=>c.actions.some(a=>ACTIONS[a.name]));
  const channel=channels.find(c=>c.name===channelName)??channels.find(c=>c.name==="youtube")??channels.find(c=>c.actions.some(a=>a.name==="search"))??channels[0];
  const operations=["auto",...(channel?.actions.filter(a=>ACTIONS[a.name]).map(a=>a.name)??[])];
  const action=operations.includes(operation)?operation:"auto";
  const url=inputUrl(value),items=reachItems(result);
  useEffect(()=>{const generation=++live.current;setChecking(true);invoke<ReachStatus>("internet_status").then(s=>{if(generation===live.current)setStatus(s);}).catch(e=>{if(generation===live.current){setError(errText(e));setVisible(true);}}).finally(()=>{if(generation===live.current)setChecking(false);});return()=>{++live.current;};},[]);
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(pending.current||!status?.installed)return;
    let query;
    try{query=homeReachRequest(value,channel,action);}catch(e){setError(e instanceof Error&&e.message==="URL_REQUIRED"?t("请粘贴完整的网页链接"):t("这个平台不支持所选操作，请换个平台或操作。"));setResult(null);setVisible(true);return;}
    pending.current=true;const generation=live.current;setBusy(true);setVisible(true);setSearched(value.trim());setError("");setResult(null);
    try{const r=await invoke<ReachResult>("internet_query",{query});if(generation===live.current)setResult(r);}
    catch(e){if(generation===live.current)setError(errText(e));}
    finally{pending.current=false;if(generation===live.current)setBusy(false);}
  }
  const failure=result?.ok===false;
  const message=busy?t("正在读取…"):error||(!status?.installed&&!checking?t("尚未安装 Agent-Reach"):failure?reachFailure(result):result?t("已读取{n}项",{n:items.length}):"");
  return <>
    {visible&&<section className="cp-home-reach-results" aria-labelledby={`${id}-results`}>
      <div className="cp-home-reach-heading"><h2 id={`${id}-results`}>{t("采集结果")}</h2><Button type="button" variant="ghost" size="sm" onClick={()=>{setVisible(false);inputRef.current?.focus();}}>{t("收起结果")}</Button></div>
      <p className="cp-home-reach-query">{searched}</p>
      <p className="cp-home-reach-status">{message}</p>
      <ReachResults items={items}/>
    </section>}
    <form onSubmit={submit} className="cp-home-reach-form" role="search" aria-label={t("联网采集")}>
      <label htmlFor={`${id}-input`} className="cp-home-reach-label">{t("关键词或网页链接")}</label>
      <input id={`${id}-input`} ref={inputRef} value={value} onChange={e=>onChange(e.target.value)} type="search" disabled={busy} required maxLength={4096} placeholder={t("输入关键词搜索，或粘贴网址读取")} autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false}/>
      <div className="cp-home-reach-controls">
        <Select label={t("渠道")} name="channel" value={channel?.name??""} options={channels.map(c=>({value:c.name,label:c.name==="youtube"?"YouTube":c.name==="github"?"GitHub":c.name==="bilibili"?t("哔哩哔哩"):c.name}))} disabled={busy||checking} onChange={v=>{setChannelName(v);setOperation("auto");}}/>
        <Select label={t("操作")} name="operation" value={action} options={operations.map(value=>({value,label:t(ACTIONS[value])}))} disabled={busy||checking} onChange={setOperation}/>
        <Button type="submit" className="cp-pill" size="sm" loading={busy||checking} disabled={busy||checking||!status?.installed||!value.trim()}>{action==="auto"?(url?t("读取链接"):t("搜索")):t(ACTIONS[action])}</Button>
        {!visible&&(busy||result||error)&&<Button type="button" variant="ghost" size="sm" onClick={()=>setVisible(true)}>{t("查看结果")}</Button>}
        <Button type="button" variant="ghost" size="sm" onClick={()=>go("agent",{tab:"reach"})}>{t("渠道设置")}</Button>
      </div>
      <p className="cp-home-reach-hint" role="status" aria-live="polite" aria-atomic="true">{busy?t("正在读取…"):visible&&message?message:checking?t("正在检查…"):!status?.installed?t("尚未安装 Agent-Reach"):t("关键词按所选平台搜索，网址自动识别读取。")}</p>
    </form>
  </>;
}
