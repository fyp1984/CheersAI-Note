import {useEffect,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import "./guides.css";

type Row={term:string;category:string;enabled:boolean};
export function Dictionary({en,target,locked,legacy}:{en:boolean;target:string;locked:boolean;legacy:boolean}){
 const t=(zh:string,english:string)=>en?english:zh;
 const [local,setLocal]=useState<string[]>([]);
 const [sync,setSync]=useState(false);
 const [query,setQuery]=useState("");
 const [rows,show]=useState<[number,Row[]]>();
 const [newTerm,write]=useState("");
 const [busy,setBusy]=useState(false);
 const [msg,tell]=useState("");
 async function run(op:"load"|"add"|"remove"|"search"|"push",term?:string){
  if(locked||busy)return;
  setBusy(true);tell("");
  try{
   if(op==="add"){await invoke("vault_add_sensitive_term",{term:newTerm.trim()});write("")}
   if(op==="remove"){
    await invoke("remove_term",{term});
    tell(t("已移除本地副本，Vault 规则未变。","Local copy removed. Vault rules are unchanged."));
   }
   if(op==="search"||op==="push")show(undefined);
   if(op==="push"){
    const n=await invoke<number>("push_terms",{target});
    tell(t("已核对全部词条，新增 "+n+" 条。","Verified all entries. Added "+n+"."));
   }
   if(op==="search"||op==="push")show(await invoke<[number,Row[]]>("vault_terms",{target,query}));
   const [terms,done]=await invoke<[string[],boolean]>("local_terms");
   setLocal(terms);setSync(done);
  }catch(e){tell(String(e))}
  finally{setBusy(false)}
 }
 useEffect(()=>{if(!locked)void run("load")},[locked,target]);
 return <div className="settings-group note-dict">
  <h3>{t("脱敏词库","Redaction dictionary")}</h3>
  {locked?<p>{t("请先解锁下方本机存储。","Unlock local storage below.")}</p>:<>
   <p>{t("本机加密保存。推送后由 Vault 脱敏。移除本地副本不影响 Vault。","Selections are encrypted locally. Push them for Vault to mask them. Removing a local copy keeps the Vault rule.")}</p>
   <details>
    <summary>{t("如何停用或删除 Vault 中的词条？","How do I disable or delete a Vault term?")}</summary>
    <ol>
      <li>{t("打开 CheersAI Vault，核对服务和数据目录。内置服务可能使用独立词库。","Check that Vault and Note use the same service and dictionary.")}</li>
      <li>{t("打开「敏感词库 → 敏感词列表」，按词条和分类检索。","Open Sensitive terms → Sensitive term list. Search by term and category.")}</li>
      <li>{t("关闭开关可停用。永久删除前请备份，再点击垃圾桶。","Switch off to disable. Back up before deleting with the trash icon.")}</li>
      <li>{t("在 Note 重新检索。若不再保护此词，请移除本机副本，防止再次推送。","Verify in Note. Remove the local copy to prevent a later push.")}</li>
    </ol>
   </details>
   <fieldset disabled={busy}>
    <form onSubmit={e=>{e.preventDefault();void run("add")}}><input maxLength={199} value={newTerm} autoComplete="off" spellCheck={false} aria-label={t("新增本地词条","Add local term")} placeholder={t("输入敏感词","Enter a term")} onChange={e=>write(e.target.value)}/><button disabled={!newTerm.trim()}>{t("添加","Add")}</button></form>
    <form onSubmit={e=>{e.preventDefault();void run("search")}}><input value={query} aria-label={t("检索词库","Search terms")} placeholder={t("筛选本机或检索 Vault","Filter or search Vault")} autoComplete="off" spellCheck={false} onChange={e=>{setQuery(e.target.value);show(undefined)}}/><button disabled={!target}>{t("检索 Vault","Search Vault")}</button></form>
    <strong>{t("本机","Local")} · {local.length} {local.length>0&&(sync?t("上次已同步","Last push verified"):t("待推送","Pending"))}</strong>
    <ul>{local.filter(v=>v.toLowerCase().includes(query.toLowerCase())).map(v=><li key={v}><span>{v}</span><button onClick={()=>void run("remove",v)}>{t("移除本地","Remove local")}</button></li>)}</ul>
    <small>{legacy&&!target?t("请先升级 Vault 运行服务，再检测连接。","Upgrade the Vault runtime and test again."):target||t("请先配置地址并检测连接。","Set the address and test the connection.")}</small>
    <div><button disabled={!target||!local.length} onClick={()=>void run("push")}>{t("推送全部本地词条","Push all local terms")} ({local.length})</button></div>
    {rows&&<><strong>Vault · {rows[0]} {rows[0]>100?t("只显示前 100 条，请缩小范围","First 100 only. Refine search."):""}</strong><ul>{rows[1].map((r,i)=><li key={i}><span>{r.term}</span><small>{r.category} · {r.enabled?t("启用","Enabled"):t("停用","Disabled")}</small></li>)}</ul></>}
   </fieldset>
   <small role="status">{busy?t("处理中…","Working…"):msg}</small>
  </>}
 </div>
}
export function GuideLink({name,children}:{name:string;children:string}){
 const [error,set]=useState(false);
 return <><button type="button" aria-label={children} onClick={()=>void invoke("resource_link",{name}).catch(()=>set(true))}>{children} ↗</button>{error&&<small role="alert"> {name==="vault"?"https://github.com/fyp1984/CheersAI-Vault/releases":"https://sso.cheersai.cloud/static/note/rc18/"+(name==="speech"?"speech-v1.zip":"components.html")}</small>}</>
}
