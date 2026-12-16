import { useEffect, useRef, useState, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { EditorView } from "@codemirror/view";
import { sections } from "./Reading";

type Picked={text:string;from:number;x:number;y:number;doc:string};
function locate(range:Range,doc:string,text:string){
  const parent=range.startContainer.parentElement?.closest<HTMLElement>("[data-utterance]");
  if(parent && parent.contains(range.endContainer)){
    const section=sections(doc).find(s=>s.name==="原文转写");
    if(!section)return -1;
    const index=Number(parent.dataset.utterance);
    const rows=section.body.split("\n");
    const prior=Array.from(parent.closest(".reading")!.querySelectorAll('[data-utterance="'+index+'"]'));
    const prefix=prior.slice(0,prior.indexOf(parent)).map(el=>el.textContent).join("");
    const before=range.cloneRange();
    before.selectNodeContents(parent);
    before.setEnd(range.startContainer,range.startOffset);
    const offset=prefix.length+before.toString().length;
    if(rows[index]?.slice(offset,offset+text.length)!==text)return -1;
    return section.from+rows.slice(0,index).reduce((n,row)=>n+row.length+1,0)+offset;
  }
  // Rendered markdown may omit syntax, metadata or entire sections.
  const at=doc.indexOf(text);
  return at>=0 && doc.indexOf(text,at+1)<0 ? at : -1;
}

export function useEditorSelection(view:RefObject<EditorView>,identity:string,en:boolean,recording:boolean){
  const [pick,setPick]=useState<Picked>();
  const [draft,setDraft]=useState<string>();
  const [message,setMessage]=useState("");
  const menu=useRef<HTMLDivElement>(null);
  const t=(zh:string,english:string)=>en?english:zh;
  useEffect(()=>{setPick(undefined);setMessage("");},[identity]);
  useEffect(()=>{
    if(!message)return;
    window.dispatchEvent(new CustomEvent("note-feedback",{detail:message}));
    const timer=setTimeout(()=>setMessage(""),4000);
    return ()=>clearTimeout(timer);
  },[message]);
  useEffect(()=>{
    if(!pick)return;
    const close=(e:Event)=>{if(!menu.current?.contains(e.target as Node))setPick(undefined);};
    const key=(e:KeyboardEvent)=>{if(e.key==="Escape")setPick(undefined);};
    document.addEventListener("pointerdown",close,true);
    document.addEventListener("keydown",key);
    return ()=>{document.removeEventListener("pointerdown",close,true);document.removeEventListener("keydown",key);};
  },[pick]);
  function context(e:React.MouseEvent<HTMLElement>){
    const v=view.current;
    if(!v)return;
    const doc=v.state.doc.toString();
    let text="",from=-1;
    if(v.dom.contains(e.target as Node)){
      const s=v.state.selection.main;
      text=doc.slice(s.from,s.to);
      from=s.from;
    }else{
      const sel=window.getSelection();
      if(!sel?.rangeCount)return;
      const range=sel.getRangeAt(0);
      const preview=e.currentTarget.querySelector(".preview-host");
      if(!preview?.contains(range.commonAncestorContainer))return;
      text=range.toString();
      from=locate(range,doc,text);
    }
    if(!text.trim())return;
    e.preventDefault();
    e.stopPropagation();
    setDraft(undefined);
    setPick({text,from,doc,x:Math.max(4,Math.min(e.clientX,innerWidth-240)),y:Math.max(4,Math.min(e.clientY,innerHeight-230))});
  }
  async function sensitive(term:string){
    setPick(undefined);
    try{
      await invoke("vault_add_sensitive_term",{term,category:"note-global"});
      setMessage(t("已加密保存到本机，请在安全管理 → 脱敏词库推送","Stored locally. Push from Security → Redaction dictionary"));
    }catch{
      setMessage(t("本机写入失败，请检查锁定状态或词条长度","Check storage lock and term length."));
    }
  }
  function change(replacement?:string){
    const v=view.current;
    if(!v||!pick)return;
    const doc=v.state.doc.toString();
    setPick(undefined);
    if(replacement!==undefined){
      if(recording || doc!==pick.doc || pick.from<0){
        setMessage(t("原文已变化，请重新选择","Text changed. Select again."));return;
      }
      v.dispatch({changes:{from:pick.from,to:pick.from+pick.text.length,insert:replacement},userEvent:"input"});
      setMessage(t("已纠错","Correction applied"));
    }else{
      const section=sections(doc).find(s=>s.name==="重点摘录");
      const quote=pick.text.trim().split("\n").map(line=>"> "+line).join("\n");
      v.dispatch({changes:{from:section?.to??doc.length,insert:(section?"\n":"\n\n## 重点摘录\n\n")+quote+"\n\n"},userEvent:"input"});
      setMessage(t("已添加到重点摘录","Added to highlights"));
    }
  }
  const blocked=recording?t("录音结束后可纠错","Stop recording to correct"):pick && pick.from<0?t("请在源码中定位后纠错","Select in source to correct"):"";
  return {context,popup:<>
    {pick && <div ref={menu} className="note-selection" style={{left:pick.x,top:pick.y}} onMouseUp={e=>e.stopPropagation()}>
      {draft===undefined?<>
        <button onClick={()=>{setPick(undefined);void navigator.clipboard.writeText(pick.text).catch(()=>setMessage(t("复制失败","Copy failed")));}}>{t("复制","Copy")}</button>
        <button disabled={pick.text.trim().length>=200} onClick={()=>void sensitive(pick.text.trim())}>{t("加入敏感词库","Add sensitive term")}</button>
        <button onClick={()=>change()}>{t("标记重点","Highlight")}</button>
        <button disabled={!!blocked} onClick={()=>setDraft(pick.text)}>{t("纠错","Correct")}</button>
        {blocked && <small>{blocked}</small>}
      </>:<form onSubmit={e=>{e.preventDefault();change(draft);}}>
        <textarea autoFocus aria-label={t("纠错","Correct")} value={draft} onChange={e=>setDraft(e.target.value)}/>
        <button type="submit" disabled={!!blocked || !draft.trim() || draft===pick.text}>{t("应用纠错","Apply correction")}</button>
        <button type="button" onClick={()=>setPick(undefined)}>{t("取消","Cancel")}</button>
      </form>}
    </div>}

  </>};
}
