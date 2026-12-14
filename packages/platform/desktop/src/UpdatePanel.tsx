import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "@tauri-apps/api/core";
import { Check, Download, RefreshCw } from "lucide-react";

const pref = "cheersai.updates.auto";
const load = () => {
  try { return localStorage.getItem(pref) !== "off"; } catch { return true; }
};
type Stage = "idle"|"checking"|"available"|"current"|"downloading"|"ready"|"installing"|"installed"|"launching";
type Check = {version: string | null; ready: boolean; installed: boolean};
export function useUpdates() {
  const [automatic,setAutomatic] = useState(load);
  const [stage,setStage]=useState<Stage>("idle");
  const [available,setAvailable]=useState<string>();
  const [error,setError]=useState("");
  const active=useRef(false);
  const run=useCallback(async (action:"check"|"download"|"install"|"restart")=>{
    if(active.current)return;
    if(!isTauri()){setError("unsupported");return;}
    setError("");
    active.current=true;
    setStage(({check:"checking",download:"downloading",install:"installing",restart:"launching"} as const)[action]);
    try{
      const result=await invoke<Check>("update_"+action,{version:available});
      if(!result)throw Error("unsupported");
      setAvailable(result.version??undefined);
      setStage(result.installed?"installed":result.ready?"ready":result.version?"available":"current");
    }catch(e){
      setStage(action==="install"?"ready":action==="restart"?"installed":available?"available":"idle");
      setError(e instanceof Error ? e.message : String(e));
    }finally{ active.current=false; }
  },[available]);
  const didCheck=useRef(false);
  useEffect(()=>{
    if(!automatic||!isTauri()||didCheck.current||stage!=="idle")return;
    const timer=setTimeout(()=>{didCheck.current=true;void run("check");},4000);
    return ()=>clearTimeout(timer);
  },[automatic,stage,run]);
  function toggle(on:boolean){
    try{localStorage.setItem(pref,on?"on":"off");setAutomatic(on);setError("");}
    catch{setError("preference");}
  }
  return {automatic,stage,available,error,toggle,run};
}
export type Updates=ReturnType<typeof useUpdates>;
export function UpdatePanel({updates:u,en,blocked}:{updates:Updates;en:boolean;blocked:boolean}){
  const t=(zh:string,english:string)=>en?english:zh;
  const status:Record<Stage,string>={
    idle:t("启动时检查 GitHub 稳定版。下载前会征得确认。","Check stable GitHub releases at launch. Downloads require confirmation."),
    checking:t("正在检查更新…","Checking for updates…"),
    available:t("可更新至","Update available:")+" "+u.available,
    current:t("当前没有更高的稳定版。","No newer stable release."),
    downloading:t("正在下载并校验签名…","Downloading and verifying the signature…"),
    ready:t("升级包已验证，可安装","Verified and ready to install:")+" "+u.available,
    installing:t("正在安装，请勿退出。","Installing. Keep this window open."),
    installed:t("已安装，重启后生效。","Installed. Restart to apply."),
    launching:t("正在重启…","Restarting…"),
  };
  const errors:Record<string,string>={
    unsupported:t("请在已安装的 macOS 客户端检查更新。","Check from the installed macOS app."),
    unpublished:t("发布渠道暂无可用更新清单，请稍后再试。","No update manifest is available from the release channel yet."),
    verify:t("升级包或版本签名无效，已取消升级。","Invalid package or version signature. Update cancelled."),
    network:t("无法连接 GitHub 更新服务，请检查网络后重试。","Cannot reach GitHub. Check your connection and retry."),
    mismatch:t("版本信息已变化，请重新检查。","Release changed. Check again."),
    busy:t("请先停止并保存录音。","Stop and save the recording first."),
    install:t("安装未完成，请将应用复制到“应用程序”后重试。","Installation incomplete. Copy the app to Applications and retry."),
    preference:t("无法保存更新偏好。","Cannot save update preferences."),
  };
  const busy=["checking","downloading","installing","launching"].includes(u.stage);
  const install=u.stage==="ready"||u.stage==="installed";
  const wait=install&&blocked;
  return <section style={{paddingBlock:12,borderBottom:"1px solid var(--border)"}}>
    <label style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12}}>
      {t("启动时自动检查更新","Automatically check at launch")}
      <input type="checkbox" checked={u.automatic} onChange={e=>u.toggle(e.target.checked)} />
    </label>
    <p className="muted" role="status" aria-live="polite">
      {u.error ? errors[u.error]??t("更新失败，请重试。","Update failed. Try again.") : status[u.stage]}
      {wait&&" "+t("请先保存笔记并结束录音或处理任务。","Save your note and finish recording or processing first.")}
    </p>
    <div className="row-buttons">
      {!install&&<button disabled={busy} onClick={()=>void u.run("check")}><RefreshCw aria-hidden="true"/> {t("检查更新","Check for updates")}</button>}
      {u.stage==="available"&&<button className="primary" onClick={()=>void u.run("download")}><Download aria-hidden="true"/> {t("下载并验证","Download and verify")}</button>}
      {u.stage==="ready"&&<button className="primary" disabled={wait} onClick={()=>void u.run("install")}><Check aria-hidden="true"/> {t("安装更新","Install update")}</button>}
      {u.stage==="installed"&&<button className="primary" disabled={wait} onClick={()=>void u.run("restart")}>{t("立即重启","Restart now")}</button>}
    </div>
  </section>;
}
