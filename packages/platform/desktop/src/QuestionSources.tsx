import {InlineMarkdown} from "./PolicyPreview";
import {useLayoutEffect,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {open} from "@tauri-apps/plugin-dialog";
import {FolderPlus,FilePlus2,Paperclip,Trash2} from "lucide-react";
import {unlock} from "./useTimeline";
import "./question-sources.css";

export type Hit={text:string;source:string;line:number;path:string};
type Preview={hits:Hit[];warnings:string[]};
type Library={path:string;name:string};
type Inputs={paths:string[];shared:string[];background:string};
type Saved=Inputs & {evidence?:{questions:string;hits:Hit[]}};
const empty=():Saved=>({paths:[],shared:[],background:""});
const basename=(p:string)=>p.split(/[\\/]/).filter(Boolean).at(-1)??p;
const translations:Record<string,string>={
  "Reference search failed":"资料检索失败。",
  "Library scan limit reached. Choose a smaller folder for complete coverage.":"扫描达到上限，请改选更小的目录。",
  "Some sources are unavailable or not UTF-8 text.":"部分资料不可用或不是 UTF-8 文本。",
  "Skipped hidden, private, linked or current-note sources.":"已跳过隐藏项、隐私目录、链接或当前笔记。",
  "Excluded unsafe or instruction-like passages.":"已排除包含指令或风险内容的段落。",
  "No usable matching passage in one or more sources.":"部分来源没有可用的关联段落。",
  "Files larger than 1 MiB were skipped.":"已跳过大于 1 MiB 的文件。",
  "Select at most 12 reference paths.":"最多选择 12 个文件或目录。",
  "Background is limited to 12000 characters.":"背景信息最多 12000 字。",
  "Cannot save reference settings":"无法保存资料设置。",
  "Cannot decrypt reference settings":"资料设置解密失败。",
  "Open a saved note first.":"请先打开已保存的笔记。",
  "Note unavailable":"笔记不可访问。",
  "Cannot access reference settings":"无法访问资料设置。",
  "Invalid reference settings":"资料设置无效。",
  "Reference data too large":"资料设置过大。",
  "Storage locked":"请先解锁本地存储。",
};
const msg=(e:unknown,en:boolean)=>en?String(e):(translations[String(e)]??String(e));
// Keep reads behind earlier writes, including across a fast note switch or remount.
let tail = Promise.resolve();
function config<T>(note:string|null,value?:T):Promise<T|null>{
  const result=tail.then(()=>access(note,value));
  tail=result.then(()=>{},()=>{});
  return result;
}
async function access<T>(note:string|null,value?:T):Promise<T|null>{
  try{return await invoke<T|null>("reference_config",{note,value});}
  catch(err){
    if(value!==undefined || String(err)!=="Storage locked")throw err;
    await unlock();
    return invoke<T|null>("reference_config",{note,value});
  }
}
async function choose(folder:boolean){
  const result=await open(folder?{directory:true,multiple:false}:{multiple:false,filters:[{name:"Markdown / Text",extensions:["md","markdown","txt"]}]});
  return typeof result==="string"?result:null;
}

export function useSources(note:string,query:string,en:boolean){
  const [libraries,setLibraries]=useState<Library[]>([]);
  const [saved,setSaved]=useState<Saved>(empty);
  const [preview,setPreview]=useState<Preview>();
  const [selected,setSelected]=useState<number[]>([]);
  const [expanded,setExpanded]=useState(false);
  const [pending,setPending]=useState(false);
  const [error,setError]=useState("");
  const [ready,setReady]=useState(false);
  const [dirty,setDirty]=useState(false);
  const queued=useRef<ReturnType<typeof setTimeout>>();
  const flush=useRef<()=>void>();
  const changeId=useRef(0);
  // A path may now refer to a replacement file. Never silently attach failed data.
  const failures=useRef(new Map<string,Saved>());
  const [recoverable,setRecoverable]=useState<Saved>();
  const [saveError,setSaveError]=useState("");
  const epoch=useRef(0);
  const revision=useRef(0);
  const [reviewQuery,setReviewQuery]=useState("");
  const [retry,setRetry]=useState(0);
  const [scope,setScope]=useState("");
  useLayoutEffect(()=>{
    const id=++epoch.current;
    setRecoverable(undefined);setSaveError("");setLibraries([]);setScope(note);setReady(false);setSaved(empty());setPreview(undefined);setSelected([]);setExpanded(false);
    setError("");setPending(false);setDirty(false);
    void Promise.all([config<Library[]>(null),note?config<Saved>(note):null]).then(([list,s])=>{
      if(epoch.current!==id)return;
      setRecoverable(failures.current.get(note));
      setLibraries(list??[]);setSaved(s??empty());setReady(true);
    }).catch(e=>{if(epoch.current===id)setError(String(e));});
    const drain=()=>flush.current?.();
    window.addEventListener("pagehide",drain);
    return ()=>{window.removeEventListener("pagehide",drain);drain();epoch.current++;};
  },[note,retry]);
  const valid=scope===note&&ready;
  const shared=saved.shared.filter(p=>libraries.some(l=>l.path===p));
  const paths=Array.from(new Set([...shared,...saved.paths]));
  const hasInput=paths.length>0 || !!saved.background.trim();
  const invalidate=()=>{revision.current++;setPreview(undefined);setSelected([]);};
  function persist(next:Saved,delay=false){
    clearTimeout(queued.current);
    flush.current=undefined;
    const version=++changeId.current;
    const id=epoch.current;
    setSaved(next);setDirty(true);setSaveError("");
    if(!note)return;
    const current=()=>epoch.current===id && version===changeId.current;
    const write=()=>{
      clearTimeout(queued.current);
      flush.current=undefined;
      void config(note,next).then(()=>{
        failures.current.delete(note);
        if(current()){setDirty(false);setRecoverable(undefined);}
      }).catch(e=>{
        failures.current.set(note,next);
        if(current())setSaveError(String(e));
      });
    };
    if(delay){
      flush.current=write;
      queued.current=setTimeout(write,350);
    }else write();
  }
  function recover(){
    if(!recoverable || !valid)return;
    invalidate();setRecoverable(undefined);setExpanded(true);
    persist({...recoverable,shared:recoverable.shared.filter(p=>libraries.some(l=>l.path===p))});
  }
  function edit(change:Partial<Inputs>){
    invalidate();setError("");
    persist({...saved,shared,...change},change.background!==undefined);
  }
  async function action(fn:()=>Promise<()=>void>){
    const id=epoch.current;
    setPending(true);setError("");
    try {const done=await fn();if(id===epoch.current)done();}
    catch(e){if(id===epoch.current)setError(String(e));}
    finally{if(id===epoch.current)setPending(false);}
  }
  const updateLibraries=(list:Library[])=>action(async()=>{
    await config(null,list);
    return ()=>{setLibraries(list);invalidate();
      const left=shared.filter(p=>list.some(l=>l.path===p));
      if(left.length!==shared.length)persist({...saved,shared:left});
    };
  });
  const addLibrary=()=>action(async()=>{
    const path=await choose(true);
    if(!path||libraries.some(l=>l.path===path))return ()=>{};
    const list=[...libraries,{path,name:basename(path)}];
    await config(null,list);
    return ()=>setLibraries(list);
  });
  const add=(folder:boolean)=>action(async()=>{
    if(paths.length>=12)throw "Select at most 12 reference paths.";
    const path=await choose(folder);
    return ()=>{if(path && !paths.includes(path))edit({paths:[...saved.paths,path]});};
  });
  const clear=()=>{
    invalidate();setError("");persist(empty());
    if(!note)setDirty(false);
  };
  const save=()=>persist({...saved,shared});
  const search=()=>action(async()=>{
    invalidate();
    const value=await invoke<Preview>("reference_preview",{query,paths,background:saved.background,note});
    if(!value)throw Error(en?"Open the desktop app for local search.":"请使用桌面客户端检索本机资料。");
    return ()=>{setReviewQuery(query);setPreview(value);setSelected(value.hits.map((_,i)=>i));};
  });
  const fresh=query.trim().startsWith(reviewQuery.trim());
  const chosen=!fresh?[]:preview?.hits.filter((_,i)=>selected.includes(i))??[];
  function record(questions:string,hits:Hit[]){
    const next={...saved,shared,evidence:hits.length?{questions,hits}:undefined};
    setExpanded(false);
    if(note && (hits.length || saved.evidence || dirty))persist(next);
    else setSaved(next);
  }
  return {recoverable,recover,saveError,fresh,retry:()=>setRetry(retry+1),note,en,libraries,saved,expanded,setExpanded,valid,pending,error,dirty,preview,selected,setSelected,chosen,
    hasInput,paths,shared,edit,save,clear,updateLibraries,addLibrary,add,search,record,revision,epoch};
}
type State=ReturnType<typeof useSources>;

export function LibrarySettings({state:s}:{state:State}){
  const {en}=s;
  const [remove,setRemove]=useState<string>();
  useLayoutEffect(()=>setRemove(undefined),[s.note,s.libraries]);
  return <section className="library-settings">
    <strong>{en?"Shared reference libraries":"公共资料库"}</strong>
    <p className="muted">{en?"Folder changes save locally. Only libraries selected in a note are searched.":"目录变更自动保存到本机。仅检索本篇勾选的资料库。"} MD · Markdown · TXT</p>
    {s.libraries.map(l=><div className="library-row" key={l.path}><span>{l.name}<small>{l.path}</small></span>
      {remove===l.path ? <>
        <button type="button" onClick={()=>setRemove(undefined)}>{en?"Cancel":"取消"}</button>
        <button type="button" disabled={!s.valid||s.pending} onClick={()=>{
          setRemove(undefined);void s.updateLibraries(s.libraries.filter(x=>x!==l));
        }}>{en?"Confirm removal":"确认移除"}</button>
      </> : <button type="button" disabled={!s.valid||s.pending} aria-label={(en?"Remove ":"移除 ")+l.name}
        onClick={()=>setRemove(l.path)}><Trash2 aria-hidden="true"/></button>}</div>)}
    <button type="button" disabled={!s.valid||s.pending} onClick={()=>void s.addLibrary()}><FolderPlus aria-hidden="true"/> {en?"Add library":"添加公共资料库"}</button>
    {s.saveError&&<p role="alert">{en?"References not saved. ":"笔记关联未保存。"}{msg(s.saveError,en)} <button type="button" disabled={s.pending} onClick={s.save}>{en?"Retry save":"重试保存"}</button></p>}
    {s.error&&<p role="alert">{msg(s.error,en)} {!s.valid&&<button type="button" onClick={s.retry}>{en?"Retry":"重试"}</button>}</p>}
  </section>;
}
export function SourcePicker({state:s,ask,busy,settings,task}:{task:"questions"|"notes"|"summary"|"checklist";state:State;ask:()=>void;busy:boolean;settings:()=>void}){
  const {en}=s;
  const [clearing,setClearing]=useState(false);
  useLayoutEffect(()=>setClearing(false),[s.note,s.saved,s.expanded]);
  const count=s.paths.length+Number(Boolean(s.saved.background.trim()));
  return <section className="source-picker">
    <button type="button" className="source-toggle" aria-expanded={s.expanded} onClick={()=>s.setExpanded(!s.expanded)}>
      <Paperclip aria-hidden="true"/>{en?"References":"智能体资料"}{count?" · "+count:""}<span>{s.expanded?"−":"+"}</span>
    </button>
    {s.recoverable&&<p role="alert">
      {en?"A previous save failed for this path. Restore only if this is the same note.":"此路径有未保存的资料，请确认仍是同一篇笔记后再恢复。"}
      <button type="button" disabled={busy||s.pending||s.dirty} onClick={s.recover}>{en?"Restore unsaved references":"恢复未保存资料"}</button>
    </p>}
    {s.expanded&&<fieldset disabled={busy||s.pending||!s.valid}>
      <div className="source-top"><strong>{en?"Shared libraries":"公共资料库"}</strong><button type="button" onClick={settings}>{en?"Manage":"管理"}</button></div>
      {s.libraries.map(l=><label key={l.path} title={l.path}><input type="checkbox" disabled={s.paths.length>=12&&!s.shared.includes(l.path)} checked={s.shared.includes(l.path)}
        onChange={e=>s.edit({shared:e.target.checked?[...s.shared,l.path]:s.shared.filter(p=>p!==l.path)})}/>{l.name}</label>)}
      <div className="source-top"><strong>{en?"This note":"仅本篇"}</strong>
        {(s.hasInput||s.saved.evidence)&&(clearing ? <>
          <button type="button" onClick={()=>setClearing(false)}>{en?"Cancel":"取消"}</button>
          <button type="button" onClick={s.clear}>{en?"Confirm clear":"确认清空"}</button>
        </> : <button type="button" className="clear-ref" onClick={()=>setClearing(true)}>{en?"Clear links & evidence":"清空关联与依据"}</button>)}
      </div>
      <div className="source-top">
        <button type="button" onClick={()=>void s.add(true)}><FolderPlus aria-hidden="true"/> {en?"Folder":"资料库"}</button>
        <button type="button" onClick={()=>void s.add(false)}><FilePlus2 aria-hidden="true"/> {en?"File":"文档"}</button>
      </div>
      <small>MD · Markdown · TXT · UTF-8</small>
      {s.saved.paths.map(path=><div className="library-row" key={path}><span title={path}>{basename(path)}</span>
        <button type="button" aria-label={(en?"Remove ":"移除 ")+basename(path)} onClick={()=>s.edit({paths:s.saved.paths.filter(p=>p!==path)})}><Trash2 aria-hidden="true"/></button></div>)}
      <textarea aria-label={en?"Background":"背景信息"} placeholder={en?"Paste background, goals or constraints…":"粘贴背景、目标或约束…"} maxLength={12000} value={s.saved.background} onChange={e=>s.edit({background:e.target.value})}/>
      <small>{s.note?(en?"Changes autosave locally with encryption.":"更改自动加密保存到本机。"):(en?"Unsaved note: session only.":"未保存的笔记只在当前会话有效。")}</small>
      <div className="source-top">
        <button type="button" disabled={!s.hasInput} onClick={()=>void s.search()}>{en?"Preview":"预览片段"}</button>
      </div>
      {s.preview?.warnings.map(w=><small key={w}>{msg(w,en)}</small>)}
      {s.preview&&!s.fresh&&<p role="alert">{en?"Note changed. Preview again.":"原话已修改，请重新预览。"}</p>}
      {s.preview&&s.fresh&&<><p>{en?"Only checked passages are used. Vault redacts online requests. Results are saved in plaintext.":"仅使用勾选片段。在线请求经 Vault 脱敏，生成结果随笔记明文保存。"} {s.chosen.length}/{s.preview.hits.length}</p>
        {s.preview.hits.map((h,i)=><label key={i} className="source-hit">
          <input type="checkbox" checked={s.selected.includes(i)} onChange={e=>{s.revision.current++;s.setSelected(e.target.checked?[...s.selected,i]:s.selected.filter(k=>k!==i))}}/>
          <span><strong title={h.path}>{h.path?h.source:(en?"Background":"粘贴背景")} · L{h.line}</strong><InlineMarkdown text={h.text}/></span>
        </label>)}
        <button type="button" className="primary" disabled={!s.chosen.length} onClick={ask}>{(en?{questions:"Ask with selection",notes:"Generate notes with selection",summary:"Summarize with selection",checklist:"Extract with selection"}:{questions:"用选中资料提问",notes:"用选中资料生成笔记",summary:"用选中资料生成摘要",checklist:"用选中资料提炼要点"})[task]}</button>
      </>}
    </fieldset>}
    {busy&&<small role="status">{en?"Generating…":"正在处理…"}</small>}
    {s.note&&s.dirty&&!s.saveError&&<small role="status">{en?"Saving references…":"正在保存关联…"}</small>}
    {s.pending&&<small role="status">{en?"Working…":"处理中…"}</small>}
    {s.saveError&&<p role="alert">{en?"References not saved. ":"笔记关联未保存。"}{msg(s.saveError,en)} <button type="button" disabled={s.pending} onClick={s.save}>{en?"Retry save":"重试保存"}</button></p>}
    {s.error&&<p role="alert">{msg(s.error,en)} {!s.valid&&<button type="button" onClick={s.retry}>{en?"Retry":"重试"}</button>}</p>}
  </section>;
}
