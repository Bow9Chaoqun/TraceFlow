/** Shared read-only Agent-Reach response contract and request construction. */
export type ReachParam = { name: string; type: string; required?: boolean };
export type ReachAction = { name: string; params: ReachParam[] };
export type ReachChannel = { name: string; description: string; actions: ReachAction[] };
export type ReachStatus = { installed: boolean; version?: string; channels: ReachChannel[]; health?: {channel:string;status:string}[] };
export type ReachItem = { title?:string;url?:string;author?:string;published_at?:string;text?:string };
export type ReachResult = {ok:boolean;items?:ReachItem[];error?:{code?:string;message?:string}};
export function safeUrl(value?:string):string|null {
  try { const u=new URL(value??"");return /^(https?:)$/.test(u.protocol)&&!u.username&&!u.password?u.href:null; }catch{return null;}
}
export function downloadable(value:string):boolean {
  const u=new URL(value);
  return /(?:^|\.)(youtube\.com|youtu\.be|bilibili\.com|b23\.tv|tiktok\.com|douyin\.com|x\.com|twitter\.com|instagram\.com|facebook\.com|xiaohongshu\.com|xhslink\.com|kuaishou\.com)$/.test(u.hostname)||/\.(mp4|webm|mov|mp3|m4a|m3u8)(?:$|\/)/i.test(u.pathname);
}
export function inputUrl(input:string):string|null {
  const text=input.trim();
  return safeUrl(/^(?:[a-z\d-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#][^\s]*)?$/i.test(text)?`https://${text}`:text);
}
export function homeReachRequest(input:string,channel:ReachChannel|undefined,operation:string) {
  const text=input.trim();if(!text||text.length>4096)throw new Error("BAD_INPUT");
  const url=inputUrl(text);
  if(!url && /^(?:https?|file|javascript|data):|^www\./i.test(text))throw new Error("URL_REQUIRED");
  if(operation==="auto"&&url)return {channel:"auto",action:"read",params:{target:url}};
  const actionName=operation==="auto"?"search":operation;
  if(["read","comments","subtitle"].includes(actionName)&&!url)throw new Error("URL_REQUIRED");
  const action=channel?.actions.find(a=>a.name===actionName);
  const primary=action?.params.find(p=>p.required&&p.type==="str");
  if(!action||!primary||!channel)throw new Error("ACTION_UNAVAILABLE");
  const params:Record<string,string|number>={[primary.name]:url??text};
  if(action.params.some(p=>p.name==="limit"))params.limit=5;
  if(action.params.some(p=>p.name==="lang"))params.lang="zh,en";
  return {channel:channel.name,action:actionName,params};
}

export function reachItems(result:ReachResult|null):ReachItem[]{
  if(!Array.isArray(result?.items))return [];
  return result.items.filter(i=>i&&typeof i==="object").slice(0,50).map(i=>Object.fromEntries(["title","url","author","published_at","text"].flatMap(k=>typeof i[k as keyof ReachItem]==="string"?[[k,i[k as keyof ReachItem]]]:[])));
}
