import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { errText, openUrl } from "@/lib/bridge";
import { safeUrl, downloadable, type ReachItem } from "@/lib/reach";
import { notify } from "@/lib/notify";
import { addJob } from "@/lib/store";
import { go } from "@/lib/route";
import "./reach.css";
export function ReachResults({items}:{items:ReachItem[]}) {
  async function download(url:string,item:ReachItem){try{const job=await addJob({url,page_title:item.title||undefined});go("downloads",{t:job.id});}catch(e){notify(t("没有开始下载"),errText(e));}}
  const open=(url:string)=>{void openUrl(url).catch(e=>notify(t("没有打开网页"),errText(e)));};
  return <div className="cp-reach-results">{items.map((item,index)=>{
    const url=safeUrl(item.url);
    return <article key={`${item.url??""}:${index}`} className="cp-reach-item">
      <h3>{item.title||item.url||t("正文")}</h3><p className="cp-sec-note">{[item.author,item.published_at].filter(Boolean).join(" · ")}</p>
      {item.text&&<details><summary>{t("查看正文")}</summary><pre>{item.text}</pre></details>}
      {url&&<div className="cp-reach-actions"><Button type="button" variant="secondary" size="sm" onClick={()=>open(url)}>{t("打开来源")}</Button>{downloadable(url)&&<Button type="button" variant="secondary" size="sm" onClick={()=>void download(url,item)}>{t("交给下载")}</Button>}</div>}
    </article>;
  })}</div>;
}
