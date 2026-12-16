import {useState,useEffect,useRef,type ReactNode} from "react";
import {invoke} from "@tauri-apps/api/core";
import {AlertTriangle,CircleAlert,Info,Activity,AudioLines,Bell} from "lucide-react";
import type {Source} from "./Timeline";
import "./recording-controls.css";

export function Pop({label,icon,children,style=""}:{label:string;icon:ReactNode;children:ReactNode;style?:string}){
  const [open,set]=useState(false);
  const box=useRef<HTMLDivElement>(null);
  const opener=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(!open)return;
    const close=(e:Event)=>{if(!box.current?.contains(e.target as Node))set(false)};
    document.addEventListener("pointerdown",close);
    document.addEventListener("focusin",close);
    return ()=>{document.removeEventListener("pointerdown",close);document.removeEventListener("focusin",close)};
  },[open]);
  return <div ref={box} className={"rc-pop "+style} onKeyDown={e=>{if(e.key==="Escape"){set(false);opener.current?.focus();}}}>
    <button type="button" className="icon-btn" ref={opener} aria-expanded={open} title={label} aria-label={label} onClick={()=>set(!open)}>{icon}</button>
    {open&&<div className="rc-card" role="group" aria-label={label} onClick={e=>{if((e.target as Element).closest("[data-end]"))set(false)}}>{children}</div>}
  </div>
}

type Kind="error"|"warning"|"exception"|"info";
const icons={error:CircleAlert,warning:AlertTriangle,exception:Activity,info:Info};
export function Notices({errors,warnings,toast,en,go}:{errors:string[];warnings:string[];toast:string;en:boolean;go:(dest:string)=>void}){
  const active=Array.from(new Set([...errors,...warnings,toast].filter(Boolean)));
  const [past,setPast]=useState<string[]>([]);
  const previous=useRef<string[]>([]);
  const snapshot=JSON.stringify(active);
  useEffect(()=>{
    const last=previous.current;
    const now:string[]=JSON.parse(snapshot);
    const ended=last.filter(m=>!now.includes(m));
    if(ended.length)setPast(old=>[...ended,...old.filter(m=>!ended.includes(m))].slice(0,8));
    previous.current=now;
  },[snapshot]);
  const items=[...active,...past.filter(m=>!active.includes(m))];
  const kind=(m:string):Kind=>/异常|中断|过载|exception|interrupt|overload/i.test(m)?"exception":
    warnings.includes(m)||/系统声未收到|麦克风未收到|部分音源|未加载|请先|已暂停|silent|paused|未确认/i.test(m)?"warning":
    errors.includes(m)||/失败|无效|无法|错误|未获得|未配置|未就绪|必须|断流|error|failed|unavailable/i.test(m)?"error":"info";
  const types=en?{error:"Error",exception:"Exception",warning:"Warning",info:"Info"}:{error:"错误",exception:"异常",warning:"警告",info:"信息"};
  const current=active.map(kind);
  const level=(["error","exception","warning","info"] as Kind[]).find(k=>current.includes(k))??"info";
  const Icon=active.length?icons[level]:Bell;
  return <Pop style={"rc-alert "+level} label={en?"Notifications":"消息详情"} icon={<><Icon size={15}/><span aria-live="polite">{active.length||""}<span className="rc-hidden">{active[0]}</span></span></>}>
    <strong>{en?"Notifications":"消息详情"}</strong>
    {!items.length&&<p>{en?"No notifications":"暂无消息"}</p>}
    {items.map((m,i)=>{
      const k=kind(m),Symbol=icons[k];
      const help=/麦克风未收到/.test(m)?
        ["sound","麦克风没有传回数据。检查系统麦克风权限和默认输入设备，对麦克风说话后复测。","Check microphone permission and default input, then speak and test.","检测音源","Audio test"]:
        /系统声未收到/.test(m)?
        ["sound","系统输出没有传回数据。播放一段声音，检查默认扬声器及系统音频录制权限。","Play audio, check output and system capture permissions.","检测音源","Audio test"]:
        /音源|音轨|系统声|音频|设备|声音|麦克风|source|audio|device|microphone/i.test(m)?
        ["sound","可能有一路未播放声音或未授权。停止并保存后，播放声音并对麦克风说话，再检测。","One input may be quiet or blocked. Save and stop, play audio and speak, then test.","检测音源","Audio test"]:
        /组件|资源|转写|plugin|transcri/i.test(m)?["plugins","检查语音包是否完整。","Check speech files.","核心插件","Speech"]:
        /脱敏|锁定|vault|locked/i.test(m)?["security","检查解锁和脱敏服务状态。","Check the lock and redaction service.","安全管理","Security"]:
        /文件|目录|保存失败|folder|storage/i.test(m)?["files","检查目录权限及磁盘空间。","Check permissions and disk space.","检查目录","Folders"]:
        /模型|model/i.test(m)?["ai","检查端点与模型。","Check endpoint and model.","模型设置","Models"]:null;
      return <article className={k} key={m}>
        <b><Symbol size={15}/>{types[k]}{i>=active.length?(en?" · Recent":" · 最近"):""}</b>
        <p>{m}</p>{help&&k!=="info"&&<><small>{help[en?2:1]}</small><button data-end onClick={()=>go(help[0])}>{help[en?4:3]}</button></>}
      </article>
    })}
    {!!past.length&&<button onClick={()=>setPast([])}>{en?"Clear history":"清除历史"}</button>}
  </Pop>
}

const signals:Record<string,[string,string]>={
  ok:["信号正常","Signal detected"],quiet:["音量过低，请说话或播放声音","Quiet. Speak or play sound"],
  clip:["峰值过高，请降低音量","Peak too high. Reduce volume"],empty:["未收到数据，请检查权限","No samples. Check permissions"],
  missing:["没有默认设备","No default device"],ambiguous:["输出兼具输入，请切换扬声器","Select a dedicated output"],
  format:["音频格式不支持","Unsupported format"],device:["无法采集，请检查设备和权限","Check device and permissions"]
};
export function InputCheck({source,en,busy,testing,setTesting}:{source:Source;en:boolean;busy:boolean;testing:boolean;setTesting:(v:boolean)=>void}){
  const [result,show]=useState<string[]>([]);
  async function test(){
    setTesting(true); show([]);
    try{
      const rows=await invoke<[string,string][]>("probe_audio",{microphone:source!=="system",systemAudio:source!=="mic"});
      show(rows.map(([name,code])=>(name==="mic"?(en?"Mic":"麦克风"):(en?"System":"系统声"))+" · "+(signals[code]??signals.device)[en?1:0]));
    }catch(e){show([String(e)])}finally{setTesting(false)}
  }
  return <div className="rc-test"><small>{en?"With permission, speak and play sound. Samples are discarded after testing (2 seconds per source).":"取得同意后，请说话并播放声音。每路约 2 秒，测试音频不保存。"}</small>
    <button disabled={busy||testing} onClick={()=>void test()}><AudioLines size={16}/>{testing?(en?"Testing…":"检测中…"):(en?"Test audio":"检测音源")}</button>
    <div role="status">{result.map(line=><p key={line}>{line}</p>)}</div></div>
}
