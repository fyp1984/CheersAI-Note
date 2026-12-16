import { useEffect, useState, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import {foldEffect,unfoldEffect,foldedRanges} from "@codemirror/language";
import { ListTree, ChevronsDown } from "lucide-react";
import type { EditorView } from "@codemirror/view";
import type { ThemeConfig } from "./theme";
import "./editor-tools.css";

type ToolsProps={
  root:RefObject<HTMLDivElement>; view:RefObject<EditorView>; en:boolean;
  source:boolean; content:string; theme:ThemeConfig; recording:boolean;
  onThemeChange?:(patch:Partial<ThemeConfig>)=>void;
};
export function EditorTools({root,view,en,source,content,theme,onThemeChange,recording}:ToolsProps){
  const [open,setOpen]=useState(false);
  const [folds,setFolds]=useState<Set<string>>(new Set());
  const [fonts,setFonts]=useState<string[]>([]);
  const [items,setItems]=useState<{name:string;level:number;go:()=>void;line?:number}[]>([]);
  useEffect(()=>{
    if(!open && !folds.size)return;
    const pane=root.current?.querySelector(".preview-host");
    if(!source && pane){
      setItems(Array.from(pane.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6,summary"),el=>({
        name:el.innerText || el.textContent || "",level:Number(el.tagName[1])||2,
        go:()=>{
          const details=el.closest("details");
          if(details)details.open=true;
          el.scrollIntoView({block:"start"});
        }
      })));
    }else{
      let fence="";
      setItems(content.split(/\r?\n/).flatMap((line,i)=>{
        const delimiter=line.match(/^ {0,3}(`{3,}|~{3,})/);
        if(delimiter && (!fence || delimiter[1].startsWith(fence)))fence=fence?"":delimiter[1];
        const match=!fence && line.match(/^ {0,3}(#{1,6})\s+(.+)/);
        if(!match)return [];
        return [{line:i+1,name:match[2],level:match[1].length,go:()=>{
          const v=view.current;
          if(!v || v.state.doc.lines<=i)return;
          v.dispatch({selection:{anchor:v.state.doc.line(i+1).from},scrollIntoView:true});
          v.focus();
        }}];
      }));
    }
  },[content,source,open,root,view,en,folds]);
  const key=(i:number)=>i+":"+items[i]?.name;
  useEffect(()=>{
    const pane=root.current?.querySelector(".preview-host");
    if(!pane||source)return;
    if(!folds.size)return;
    const hidden:Element[]=[];
    const heads=Array.from(pane.querySelectorAll("h1,h2,h3,h4,h5,h6,summary"));
    function hide(node:Element){node.classList.add("outline-hidden");hidden.push(node);}
    heads.forEach((head,i)=>{
      if(!folds.has(key(i)))return;
      if(head.matches("summary")){(head.parentElement as HTMLDetailsElement).open=false;return;}
      const end=heads.find((_,j)=>j>i && items[j]?.level<=items[i]?.level);
      let node:Element|null=head;
      while(node && node!==pane){
        let next:Element|null=node.nextElementSibling;
        while(next){
          if(end && next.contains(end))return;
          hide(next);
          next=next.nextElementSibling;
        }
        node=node.parentElement;
      }
    });
    return ()=>hidden.forEach(el=>el.classList.remove("outline-hidden"));
  },[items,folds,root,source,content]);
  function toggle(i:number){
    const item=items[i],v=view.current,closing=!folds.has(key(i));
    if(source && item.line && v){
      const doc=v.state.doc;
      const next=items.find((it,j)=>j>i&&it.level<=item.level);
      const from=doc.line(item.line).to;
      const to=next?.line?doc.line(next.line).from-1:doc.length;
      if(to<=from)return;
      const effects:import("@codemirror/state").StateEffect<unknown>[]=[];
      if(closing)effects.push(foldEffect.of({from,to}));
      else foldedRanges(v.state).between(from,from+1,(a,b)=>{if(a===from)effects.push(unfoldEffect.of({from:a,to:b}))});
      v.dispatch({effects});
    }
    if(!closing)item.go();
    const update=new Set(folds);
    if(closing)update.add(key(i));else update.delete(key(i));
    setFolds(update);
  }
  const current=(theme.fontBody||"system-ui").split(",")[0].replace(/["']/g,"").trim();
  const title=en?"Outline":"目录";
  return <>
    <div className="note-tools">
      <button aria-expanded={open} aria-controls="note-outline" onClick={()=>setOpen(!open)}>
        <ListTree size={16}/>{title}
      </button>
      {onThemeChange && <>
        <select aria-label={en?"Body font":"正文字体"} value={current}
          onFocus={()=>{if(!fonts.length)void invoke<string[]>("list_fonts").then(list=>setFonts(list??[])).catch(()=>{});}}
          onChange={e=>onThemeChange({fontBody:JSON.stringify(e.target.value)+", system-ui, sans-serif"})}>
          {[...new Set([current,...fonts,"system-ui","serif","monospace"])].map(f=><option value={f} key={f}>{f==="system-ui"||f==="-apple-system"?(en?"System":"系统默认"):f}</option>)}
        </select>
        <button aria-label={en?"Smaller text":"缩小字号"} disabled={theme.fontSize<=12} onClick={()=>onThemeChange({fontSize:theme.fontSize-1})}>A−</button>
        <span>{theme.fontSize}</span>
        <button aria-label={en?"Larger text":"放大字号"} disabled={theme.fontSize>=24} onClick={()=>onThemeChange({fontSize:theme.fontSize+1})}>A+</button>
      </>}
      {recording && <button style={{marginLeft:"auto"}} onClick={()=>{
        root.current?.querySelectorAll(".cm-scroller,.preview-host").forEach(el=>el.scrollTop=el.scrollHeight);
      }}><ChevronsDown size={15}/>{en?"Bottom":"回到底部"}</button>}
    </div>
    {open && <nav id="note-outline" aria-label={title}>
      {!items.length && <span>{en?"No headings":"暂无标题"}</span>}
      {items.map(({name,level,go},i)=><div className="outline-row" key={i} style={{paddingLeft:(level-1)*8}}>
        <button aria-label={(folds.has(key(i))?(en?"Expand ":"展开"):(en?"Fold ":"折叠"))+name} aria-expanded={!folds.has(key(i))} onClick={()=>toggle(i)}>{folds.has(key(i))?"▸":"▾"}</button>
        <button title={name} onClick={()=>folds.has(key(i))?toggle(i):go()}>{name}</button>
      </div>)}
    </nav>}
  </>;
}
