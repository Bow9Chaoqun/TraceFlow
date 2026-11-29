import { useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select } from "@/components/ui/select";
import { TextArea } from "@/components/ui/text-area";
import { TextField } from "@/components/ui/text-field";
import { t } from "@/i18n";
import { invoke, errText, openUrl } from "@/lib/bridge";
import "./iterlay.css";
type Media = { id: string | number; title: string; kind: string; exists: boolean };
type Connection = { directory: string; boards: {id:string;name:string}[]; providers: {id:string;name:string;kind:string;model:string;ready:boolean}[] };
type Task = {kind:string;id:string};
function restoredTask(): Task|null { try { const value=JSON.parse(localStorage.getItem("traceflow.iterlay.task")||"null");return value && ["image","video"].includes(value.kind) && typeof value.id === "string" ? value : null; }catch{return null;} }
export function Iterlay({ initialAssetIds = [] }: {initialAssetIds?:number[]}) {
  const id=useId();
  const [connection,setConnection]=useState<Connection|null>(null);
  const [directory,setDirectory]=useState("");
  const [board,setBoard]=useState("");
  const [local,setLocal]=useState<Media[]>([]),[remote,setRemote]=useState<Media[]>([]);
  const [sendIds,setSendIds]=useState<(string|number)[]>([]),[importIds,setImportIds]=useState<(string|number)[]>([]);
  const [kind,setKind]=useState("image"),[provider,setProvider]=useState("");
  const [prompt,setPrompt]=useState("");
  const [task,setTask]=useState<Task|null>(restoredTask),[taskResult,setTaskResult]=useState("");
  const [busy,setBusy]=useState(""),[message,setMessage]=useState("");
  const pending=useRef(false), generation=useRef(0);
  const providers=connection?.providers.filter(p=>p.kind===kind)??[];
  const activeProvider=providers.find(p=>p.id===provider)??providers[0];
  async function work(name:string,fn:()=>Promise<void>) {
    if(pending.current)return;pending.current=true;setBusy(name);setMessage("");
    try{await fn();}catch(e){setMessage(errText(e));}finally{pending.current=false;setBusy("");}
  }
  async function connect(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();await work("connect",async()=>{
      const c=await invoke<Connection>("iterlay_connect",{directory:directory.trim()||null});setConnection(c);setDirectory(c.directory);
      setLocal(await invoke<Media[]>("iterlay_local_assets",{assetIds:initialAssetIds.length?initialAssetIds:null}));
      const selected=c.boards.some(b=>b.id===board)?board:c.boards[0]?.id||"";setBoard(selected);
      setRemote(selected?await invoke<Media[]>("iterlay_board_items",{boardId:selected}):[]);
      setSendIds(initialAssetIds);setImportIds([]);setMessage(t("Iterlay 已连接"));
    });
  }
  async function changeBoard(value:string) {
    setBoard(value);setRemote([]);setImportIds([]);const current=++generation.current;
    try{const items=await invoke<Media[]>("iterlay_board_items",{boardId:value});if(current===generation.current)setRemote(items);}catch(e){if(current===generation.current)setMessage(errText(e));}
  }
  function select(list:(string|number)[],value:string|number,on:boolean,set:(v:(string|number)[])=>void) {set(on?[...list,value].slice(0,10):list.filter(i=>i!==value));}
  async function transfer(direction:"send"|"import") {
    await work(direction,async()=>{
      const r=await invoke<{sent?:number[];added?:number[];failed:{id:string|number;message:string}[]}>(`iterlay_${direction}`,direction==="send"?{boardId:board,assetIds:sendIds}:{boardId:board,nodeIds:importIds});
      const succeeded=(r.sent??r.added??[]).length;
      setMessage(t("已处理{n}项，失败{failed}项",{n:succeeded,failed:r.failed.length})+(r.failed.length?"\n"+r.failed.map(f=>`${f.id}: ${f.message}`).join("\n"):""));
      if(direction==="send")setSendIds(r.failed.map(f=>Number(f.id)));else setImportIds(r.failed.map(f=>String(f.id)));
      setLocal(await invoke<Media[]>("iterlay_local_assets",{assetIds:initialAssetIds.length?initialAssetIds:null}));setRemote(await invoke<Media[]>("iterlay_board_items",{boardId:board}));
    });
  }
  async function generate(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();if(!activeProvider)return;
    await work("generate",async()=>{
      const r=await invoke<{generationId?:string;videoGenerationId?:string}>("iterlay_generate",{query:{board_id:board,kind,provider_id:activeProvider.id,prompt:prompt.trim()}});
      const taskId=r.generationId??r.videoGenerationId;
      if(!taskId)throw new Error(t("没有收到任务编号，请在 Iterlay 中检查后再提交。"));
      const task={kind,id:taskId};setTask(task);setTaskResult("");localStorage.setItem("traceflow.iterlay.task",JSON.stringify(task));setMessage(t("任务已提交，可查询进度；关闭此页面不会取消任务。"));
    });
  }
  function mediaList(items:Media[],selected:(string|number)[],set:(v:(string|number)[])=>void) {
    return <div className="cp-iterlay-media">{items.length?items.map(item=><Checkbox key={item.id} label={item.title} description={!item.exists?t("文件缺失"):item.kind} disabled={!!busy||!item.exists||selected.length>=10&&!selected.includes(item.id)} checked={selected.includes(item.id)} onChange={e=>select(selected,item.id,e.target.checked,set)}/>):<p className="cp-sec-note">{t("没有可用的图片或视频")}</p>}</div>;
  }
  return <section className="cp-sec cp-iterlay" aria-labelledby={`${id}-title`}>
    <div className="cp-sec-h"><h2 id={`${id}-title`}>Iterlay</h2><p>{t("素材双向流转，使用已配置的模型创作图片和视频。")}</p></div>
    <div className="cp-pane cp-iterlay-pane">
      <form onSubmit={connect}><TextField label={t("Iterlay 用户数据目录")} name="iterlay-directory" value={directory} onChange={e=>setDirectory(e.target.value)} maxLength={4096} hint={t("留空使用默认目录；网页版开发模式请选择其 user-data 文件夹。")} />
        <div className="cp-reach-actions"><Button type="button" variant="ghost" size="sm" disabled={!!busy} onClick={()=>void work("pick",async()=>{const path=await invoke<string|null>("pick_folder",{title:t("选择文件夹")});if(path)setDirectory(path);})}>{t("选择文件夹")}</Button><Button type="submit" className="cp-pill" size="sm" loading={busy==="connect"} disabled={!!busy}>{t("连接或刷新")}</Button><Button type="button" variant="ghost" size="sm" onClick={()=>void openUrl("http://127.0.0.1:5180/").catch(e=>setMessage(errText(e)))}>{t("打开 Iterlay 网页")}</Button></div>
      </form>
      {connection&&<>
        <Select label={t("目标画板")} value={board} options={connection.boards.map(b=>({value:b.id,label:b.name}))} disabled={!!busy} onChange={value=>void changeBoard(value)}/>
        {!connection.boards.length?<p className="cp-sec-note">{t("请先在 Iterlay 创建画板，再刷新连接。")}</p>:<>
          <div className="cp-iterlay-block"><h3>{t("素材库 → Iterlay")}</h3><p className="cp-sec-note">{t("选择最多 10 项，每个文件不超过 20 MiB。")}</p>{mediaList(local,sendIds,setSendIds)}<Button type="button" variant="secondary" size="sm" loading={busy==="send"} disabled={!!busy||!sendIds.length} onClick={()=>void transfer("send")}>{t("发送选中素材")}</Button></div>
          <div className="cp-iterlay-block"><h3>{t("Iterlay → 素材库")}</h3><p className="cp-sec-note">{t("复制选中结果到 TraceFlow 保存目录，重复导入不会重复入库。")}</p>{mediaList(remote,importIds,setImportIds)}<div className="cp-reach-actions"><Button type="button" variant="secondary" size="sm" loading={busy==="import"} disabled={!!busy||!importIds.length} onClick={()=>void transfer("import")}>{t("导入选中结果")}</Button><Button type="button" variant="ghost" size="sm" disabled={!!busy} onClick={()=>void work("refresh",async()=>{setRemote(await invoke<Media[]>("iterlay_board_items",{boardId:board}));setImportIds([]);})}>{t("刷新画板素材")}</Button></div></div>
          <div className="cp-iterlay-block"><h3>{t("手动生成")}</h3><p className="cp-sec-note">{t("每次点击才提交，可能产生模型费用。视频默认纯文字生成 5 秒，不发送画板中的其他素材。")}</p>
            <form onSubmit={generate}><fieldset disabled={!!busy} className="cp-reach-fields"><div className="cp-reach-pair"><Select label={t("类型")} value={kind} options={[{value:"image",label:t("图片")},{value:"video",label:t("视频")}]} onChange={value=>{setKind(value);setProvider("");}}/><Select label={t("模型服务")} value={activeProvider?.id??""} options={providers.map(p=>({value:p.id,label:`${p.name} · ${p.model}`}))} onChange={setProvider}/></div><TextArea label={t("创作提示词")} name="prompt" required maxLength={6000} minRows={3} value={prompt} onChange={e=>setPrompt(e.target.value)}/><Button type="submit" className="cp-pill" size="sm" loading={busy==="generate"} disabled={!activeProvider?.ready}>{t("提交生成（可能计费）")}</Button></fieldset></form>
            {!activeProvider?.ready&&<p className="cp-sec-note">{t("请先在 Iterlay 配置可用的模型服务。")}</p>}
          </div>
        </>}
        {task&&<div className="cp-iterlay-block"><p className="cp-sec-note">{t("最近任务")} · {task.id}</p><Button type="button" variant="secondary" size="sm" disabled={!!busy} onClick={()=>void work("task",async()=>{const result=await invoke<{status?:string;error?:string;job?:{error?:string}}|null>("iterlay_task",task);const status=result?.status;setTaskResult(!result?t("没有找到任务"):status==="succeeded"||status==="completed"?t("已完成，请刷新画板素材后导入结果。"):status==="failed"?t("生成失败")+": "+(result.error||result.job?.error||""):status==="cancelled"?t("已取消"):t("正在生成，请稍后查询进度。"));})}>{t("查询进度")}</Button>{taskResult&&<pre className="cp-iterlay-task">{taskResult}</pre>}</div>}
      </>}
      <p role="status" aria-live="polite" className="cp-reach-note">{message}</p>
    </div>
  </section>;
}
