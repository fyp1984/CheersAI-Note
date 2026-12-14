import {Notice,type Feedback} from "./FormField";
import {message} from "./messages";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

type Policy = { locked: boolean; autoUnlock: boolean };
export function useRecordingSecurity(){
  const [policy,setPolicy]=useState<Policy>();
  const [error,setError]=useState("");
  const [pending,setPending]=useState(false);
  useEffect(()=>{
    let active=true;
    invoke<Policy>("recording_security_status").then(value=>{
      if(active && typeof value?.locked==="boolean")setPolicy(value);
    }).catch(e=>{if(active)setError(String(e));});
    return ()=>{active=false;};
  },[]);
  async function change(next:Policy){
    if(pending)return;
    setPending(true);
    try {
      const value=await invoke<Policy>("recording_security_set",next);
      if(typeof value?.locked!=="boolean")throw Error("Invalid recording security response");
      setPolicy(value);setError("");
    }catch(e){setError(String(e));}
    finally{setPending(false);}
  }
  return {locked:policy?.locked??true,autoUnlock:policy?.autoUnlock??false,ready:!!policy,error,pending,change};
}
export type SecurityProps={security:ReturnType<typeof useRecordingSecurity>;blocked:boolean};
export function RecordingSecurity({security:s,blocked,en}:SecurityProps & {en:boolean}){
  const label=(zh:string,english:string)=>en?english:zh;
  return <><VaultSettings en={en}/><div className="settings-group recording-security">
    <h3>{label("录音与索引始终加密","Recordings and indexes are always encrypted")}</h3>
    <p>{label("使用 AES-256-GCM，主密钥由系统钥匙串管理。锁定会停止回听并关闭录音访问，不删除文件。","AES-256-GCM with a key held by the system keychain. Locking stops playback and closes access without deleting files.")}</p>
    <div className="setting-row">
      <strong role="status">{s.locked?label("录音已锁定","Recordings locked"):label("已解锁，可回听","Unlocked for playback")}</strong>
      <button className="primary" data-lock-action disabled={blocked||s.pending}
        onClick={()=>void s.change({locked:!s.locked,autoUnlock:s.autoUnlock})}>
        {s.locked?label("解锁并解密回听","Unlock for playback"):label("立即锁定","Lock now")}
      </button>
    </div>
    <label>{label("启动后允许自动解锁","Allow automatic unlock on launch")}
      <input type="checkbox" checked={s.autoUnlock} disabled={blocked||s.pending||!s.ready}
        onChange={e=>void s.change({locked:s.locked,autoUnlock:e.target.checked})}/>
    </label>
    {blocked&&<p>{label("请等待录音、保存、导出或音频处理完成。","Finish recording, saving, exporting or processing first.")}</p>}
    {s.error&&<Notice feedback={{kind:"error",text:message(s.error,en?"en":"zh-CN")}}/>}
    <p className="muted">{label("这是应用内访问锁，不是独立密码。回听在内存中解密。Markdown、草稿及另存的 WAV 为明文，有文件权限的应用仍可读取。","This is an app lock, not a separate password. Playback decrypts in memory. Markdown, drafts and exported WAVs remain readable by apps with file access.")}</p>
  </div></>;
}

const loopback="127.0.0.1";
type VaultStatus={host:string|null;port:number|null;ready:boolean;unlocked:boolean};
function allowedHost(host:string){
  if(host===loopback)return true;
  const parts=host.split(".");
  if(parts.length!==4||parts.some(p=>!/^(0|[1-9]\d{0,2})$/.test(p)||Number(p)>255))return false;
  const [a,b]=parts.map(Number);
  return a===10 || (a===172&&b>=16&&b<=31) || (a===192&&b===168);
}

const vaultErrors:Record<string,string>={
  "Vault 本机端口不可用":"Local Vault port unavailable. Save a different port.",
  "Vault 本机缺少运行组件":"Local Vault runtime missing.",
  "Vault 正在启动":"Vault is starting.",
  "Vault 启动超时":"Vault startup timed out.",
  "Vault 启动时退出":"Vault exited during startup.",
  "Vault 配置读取失败":"Could not read Vault settings.",
  "Vault 地址配置无效":"Invalid Vault address.",
  "Vault 无法创建数据目录":"Could not create the Vault data directory.",
  "Vault 无法打开启动锁":"Could not open the Vault startup lock.",
  "Vault 状态读取失败":"Could not read Vault status.",
  "Vault 请先保存本机端口":"Save the local Vault port first.",
  "Vault 仅可启动 127.0.0.1 本机服务":"Only Vault on 127.0.0.1 can be started here.",
  "Vault 启动任务失败":"Could not start the Vault task.",
  "Vault 启动失败":"Could not start Vault.",
};

function VaultSettings({en}:{en:boolean}){
  const t=(zh:string,english:string)=>en?english:zh;
  const [host,setHost]=useState(loopback);
  const [port,setPort]=useState("15483");
  const [saved,setSaved]=useState<{host:string;port:number}>();
  const [ready,setReady]=useState<boolean>();
  const [pending,setPending]=useState(true);
  const [feedback,setFeedback]=useState<Feedback>();
  const local=host.trim()===loopback;
  const matches=!!saved&&saved.host===host.trim()&&String(saved.port)===port;
  useEffect(()=>{
    let active=true;
    invoke<VaultStatus>("privacy_status",{probe:false}).then(state=>{
      if(!active)return;
      const address=state.host||loopback;
      setHost(address);
      if(state.port){
        setPort(String(state.port));
        setSaved({host:address,port:state.port});
        setReady(undefined);
      }
    }).catch(e=>{if(active)setFeedback({kind:"error",text:String(e)});})
      .finally(()=>{if(active)setPending(false);});
    return ()=>{active=false;};
  },[]);
  async function run(action:"save"|"check"|"start"){
    if(pending)return;
    const target={host:host.trim(),port:Number(port)};
    if(!allowedHost(target.host)||!/^\d{1,5}$/.test(port)||target.port<1||target.port>65535){
      setFeedback({kind:"error",text:t("请输入 127.0.0.1 或私网 IPv4，端口范围为 1–65535。","Enter 127.0.0.1 or a private IPv4 address and a port from 1 to 65535.")});
      return;
    }
    if(action!=="save"&&(!matches||(action==="start"&&!local)))return;
    setPending(true);
    setFeedback(undefined);
    setReady(undefined);
    try{
      if(action==="save"){
        await invoke("configure_vault",target);
        setSaved(target);
        setHost(target.host);
        setPort(String(target.port));
        setFeedback({kind:"success",text:t("地址已保存，尚未检测。","Address saved. Connection not checked.")});
      }else{
        if(action==="start")await invoke("start_local_vault");
        const state=await invoke<VaultStatus>("privacy_status");
        if(state.host!==target.host||state.port!==target.port){
          setSaved(undefined);
          throw Error(t("地址已变更，请重新打开安全管理。","Address changed. Reopen Security."));
        }
        setReady(state.ready);
        if(action==="start"&&!state.ready)setFeedback({kind:"info",text:t("已请求启动，请稍后检测。","Start requested. Check again shortly.")});
      }
    }catch(e){setFeedback({kind:"error",text:e instanceof Error?e.message:String(e)});}
    finally{setPending(false);}
  }
  return <div className="settings-group vault-settings" onInput={()=>setFeedback(undefined)}>
    <h3>{t("Vault 脱敏服务","Vault redaction")}</h3>
    <p>{t("本机使用 127.0.0.1。远程仅支持私网 IPv4，原文和敏感词将通过 HTTPS 发送至指定的 Vault。","Use 127.0.0.1 locally. Remote Vault requires a private IPv4 address and receives original text and sensitive terms over HTTPS.")}</p>
    <label>{t("IP 地址","IP address")}<input value={host} disabled={pending} spellCheck={false} onChange={e=>setHost(e.target.value)}/></label>
    <label>{t("端口","Port")}<input value={port} disabled={pending} inputMode="numeric" onChange={e=>setPort(e.target.value)}/></label>
    <div className="row-buttons">
      <button className="primary" disabled={pending} onClick={()=>void run("save")}>{t("保存地址","Save address")}</button>
      <button disabled={pending||!matches} onClick={()=>void run("check")}>{t("检测连接","Check connection")}</button>
      {local&&<button disabled={pending||!matches} onClick={()=>void run("start")}>{t("启动本机 Vault","Start local Vault")}</button>}
    </div>
    <Notice feedback={pending?{kind:"info",text:t("处理中…","Working…")}:feedback?
      {...feedback,text:en?vaultErrors[feedback.text]??message(feedback.text,"en"):feedback.text}:!matches?
      {kind:"info",text:t("请先保存 IP 和端口，再检测或启动。","Save the IP and port before checking or starting.")}:
      ready===undefined?{kind:"info",text:t("已保存地址，可检测连接。","Address saved. Check the connection when needed.")}:ready?{kind:"success",text:t("脱敏服务已就绪","Redaction service ready")}:
      {kind:"info",text:t("脱敏服务尚未就绪，请检测连接。","Redaction service not ready. Check the connection.")}}/>
  </div>;
}
