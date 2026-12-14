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
async function config<T>(note:string|null,value?:T):Promise<T|null>{
  try{return await invoke<T|null>("reference_config",{note,value});}
  catch(err){
    if(String(err)!=="Storage locked")throw err;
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
  const epoch=useRef(0);
  const revision=useRef(0);
  const [reviewQuery,setReviewQuery]=useState("");
  const [retry,setRetry]=useState(0);
  const [scope,setScope]=useState("");
  useLayoutEffect(()=>{
    const id=++epoch.current;
    setScope(note);setReady(false);setSaved(empty());setPreview(undefined);setSelected([]);setExpanded(false);
    setError("");setPending(false);setDirty(false);
    void Promise.all([config<Library[]>(null),note?config<Saved>(note):null]).then(([list,s])=>{
      if(epoch.current!==id)return;
      setLibraries(list??[]);setSaved(s??empty());setReady(true);
    }).catch(e=>{if(epoch.current===id)setError(String(e));});
    return ()=>{epoch.current++;};
  },[note,retry]);
  const valid=scope===note&&ready;
  const shared=saved.shared.filter(p=>libraries.some(l=>l.path===p));
  const paths=Array.from(new Set([...shared,...saved.paths]));
  const hasInput=paths.length>0 || !!saved.background.trim();
  const invalidate=()=>{revision.current++;setPreview(undefined);setSelected([]);};
  function edit(change:Partial<Inputs>){
    invalidate();setDirty(true);setError("");setSaved({...saved,shared,...change});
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
      if(left.length!==shared.length){setSaved({...saved,shared:left});setDirty(true);}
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
  const clear=()=>action(async()=>{
    const reset=empty();
    if(note)await config(note,reset);
    return ()=>{invalidate();setDirty(false);setSaved(reset);};
  });
  const save=()=>action(async()=>{
    if(note)await config(note,{...saved,shared});
    return ()=>setDirty(false);
  });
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
    const id=epoch.current;
    setSaved(next);setExpanded(false);
    if(note && (hits.length || saved.evidence || dirty)){
      setPending(true);
      void config(note,next).then(()=>{if(epoch.current===id)setDirty(false);}).catch(e=>{
      if(epoch.current===id){setDirty(true);setExpanded(true);setError(String(e));}
    }).finally(()=>{if(epoch.current===id)setPending(false);});
    }
  }
  return {fresh,retry:()=>setRetry(retry+1),note,en,libraries,saved,expanded,setExpanded,valid,pending,error,dirty,preview,selected,setSelected,chosen,
    hasInput,paths,shared,edit,save,clear,updateLibraries,addLibrary,add,search,record,revision,epoch};
}
type State=ReturnType<typeof useSources>;

export function LibrarySettings({state:s}:{state:State}){
  const {en}=s;
  return <section className="library-settings">
    <strong>{en?"Shared reference libraries":"公共资料库"}</strong>
    <p className="muted">{en?"Register folders here. Only libraries selected in a note are searched.":"登记常用目录，在笔记副驾中勾选后才会检索。"} MD · Markdown · TXT</p>
    {s.libraries.map(l=><div className="library-row" key={l.path}><span>{l.name}<small>{l.path}</small></span>
      <button disabled={s.pending} aria-label={(en?"Remove ":"移除 ")+l.name} onClick={()=>void s.updateLibraries(s.libraries.filter(x=>x!==l))}><Trash2 aria-hidden="true"/></button></div>)}
    <button disabled={!s.valid||s.pending} onClick={()=>void s.addLibrary()}><FolderPlus aria-hidden="true"/> {en?"Add library":"添加公共资料库"}</button>
    {s.error&&<p role="alert">{msg(s.error,en)} {!s.valid&&<button onClick={s.retry}>{en?"Retry":"重试"}</button>}</p>}
  </section>;
}
export function SourcePicker({state:s,ask,busy,settings,task}:{task:"questions"|"notes"|"summary"|"checklist";state:State;ask:()=>void;busy:boolean;settings:()=>void}){
  const {en}=s;
  const count=s.paths.length+Number(Boolean(s.saved.background.trim()));
  return <section className="source-picker">
    <button className="source-toggle" aria-expanded={s.expanded} onClick={()=>s.setExpanded(!s.expanded)}>
      <Paperclip aria-hidden="true"/>{en?"References":"智能体资料"}{count?" · "+count:""}<span>{s.expanded?"−":"+"}</span>
    </button>
    {s.expanded&&<fieldset disabled={busy||s.pending||!s.valid}>
      <div className="source-top"><strong>{en?"Shared libraries":"公共资料库"}</strong><button onClick={settings}>{en?"Manage":"管理"}</button></div>
      {s.libraries.map(l=><label key={l.path} title={l.path}><input type="checkbox" disabled={s.paths.length>=12&&!s.shared.includes(l.path)} checked={s.shared.includes(l.path)}
        onChange={e=>s.edit({shared:e.target.checked?[...s.shared,l.path]:s.shared.filter(p=>p!==l.path)})}/>{l.name}</label>)}
      <div className="source-top"><strong>{en?"This note":"仅本篇"}</strong>
        {(s.hasInput||s.saved.evidence)&&<button className="clear-ref" onClick={()=>void s.clear()}>{en?"Clear links & evidence":"清空关联与依据"}</button>}
      </div>
      <div className="source-top">
        <button onClick={()=>void s.add(true)}><FolderPlus aria-hidden="true"/> {en?"Folder":"资料库"}</button>
        <button onClick={()=>void s.add(false)}><FilePlus2 aria-hidden="true"/> {en?"File":"文档"}</button>
      </div>
      <small>MD · Markdown · TXT · UTF-8</small>
      {s.saved.paths.map(path=><div className="library-row" key={path}><span title={path}>{basename(path)}</span>
        <button aria-label={(en?"Remove ":"移除 ")+basename(path)} onClick={()=>s.edit({paths:s.saved.paths.filter(p=>p!==path)})}><Trash2 aria-hidden="true"/></button></div>)}
      <textarea aria-label={en?"Background":"背景信息"} placeholder={en?"Paste background, goals or constraints…":"粘贴背景、目标或约束…"} maxLength={12000} value={s.saved.background} onChange={e=>s.edit({background:e.target.value})}/>
      <small>{s.note?(en?"Saved locally with encryption on Save or generation.":"保存或生成后加密存于本机。"):(en?"Unsaved note: session only.":"未保存的笔记只在当前会话有效。")}</small>
      <div className="source-top">
        <button disabled={!s.dirty||!s.note} onClick={()=>void s.save()}>{en?"Save":"保存关联"}</button>
        <button disabled={!s.hasInput} onClick={()=>void s.search()}>{en?"Preview":"预览片段"}</button>
      </div>
      {s.preview?.warnings.map(w=><small key={w}>{msg(w,en)}</small>)}
      {s.preview&&!s.fresh&&<p role="alert">{en?"Note changed. Preview again.":"原话已修改，请重新预览。"}</p>}
      {s.preview&&s.fresh&&<><p>{en?"Only checked passages are used. Vault redacts online requests. Results are saved in plaintext.":"仅使用勾选片段。在线请求经 Vault 脱敏，生成结果随笔记明文保存。"} {s.chosen.length}/{s.preview.hits.length}</p>
        {s.preview.hits.map((h,i)=><label key={i} className="source-hit">
          <input type="checkbox" checked={s.selected.includes(i)} onChange={e=>{s.revision.current++;s.setSelected(e.target.checked?[...s.selected,i]:s.selected.filter(k=>k!==i))}}/>
          <span><strong title={h.path}>{h.path?h.source:(en?"Background":"粘贴背景")} · L{h.line}</strong><InlineMarkdown text={h.text}/></span>
        </label>)}
        <button className="primary" disabled={!s.chosen.length} onClick={ask}>{(en?{questions:"Ask with selection",notes:"Generate notes with selection",summary:"Summarize with selection",checklist:"Extract with selection"}:{questions:"用选中资料提问",notes:"用选中资料生成笔记",summary:"用选中资料生成摘要",checklist:"用选中资料提炼要点"})[task]}</button>
      </>}
    </fieldset>}
    {busy&&<small role="status">{en?"Generating…":"正在处理…"}</small>}
    {s.dirty&&!s.pending&&<small>{en?"Unsaved reference changes":"关联尚未保存"}</small>}
    {s.pending&&<small role="status">{en?"Working…":"处理中…"}</small>}
    {s.error&&<p role="alert">{msg(s.error,en)} {!s.valid&&<button onClick={s.retry}>{en?"Retry":"重试"}</button>}</p>}
  </section>;
}
