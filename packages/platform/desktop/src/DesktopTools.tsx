import {useLayoutEffect,useRef,type ReactNode} from "react";
import {Info,Palette,TextCursorInput,FolderOpen,ShieldCheck,Keyboard,Blocks,BookOpen,Sparkles,type LucideIcon} from "lucide-react";

export const settingIcons:Record<string,LucideIcon>={about:Info,appearance:Palette,editor:TextCursorInput,files:FolderOpen,security:ShieldCheck,hotkeys:Keyboard,plugins:Blocks,skills:BookOpen,ai:Sparkles};

export function ToolStrip({label,children}:{label:string;children:ReactNode}){
  const bar=useRef<HTMLDivElement>(null);
  function items(){return Array.from(bar.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')??[]);}
  function enter(button:HTMLButtonElement){
    for(const item of items()) item.tabIndex=item===button?0:-1;
  }
  useLayoutEffect(()=>{
    const list=items();
    if(list.length)enter(list.find(b=>b.tabIndex===0)??list[0]);
  });
  return <div ref={bar} className="toolbar" role="toolbar" aria-label={label}
    onFocus={e=>{if(e.target instanceof HTMLButtonElement)enter(e.target);}}
    onKeyDown={e=>{
      const list=items(), i=list.indexOf(e.target as HTMLButtonElement);
      if(i<0)return;
      const next:Record<string,number>={ArrowLeft:(i+list.length-1)%list.length,ArrowRight:(i+1)%list.length,Home:0,End:list.length-1};
      if(Object.hasOwn(next,e.key)){e.preventDefault();list[next[e.key]].focus();}
    }}>{children}</div>;
}

export function Tool({icon:Icon,label,run,style,disabled,dirty,tip}:{
  icon:LucideIcon;label:string;run:()=>void;style:"both"|"icon"|"text";disabled?:boolean;dirty?:boolean;tip?:string
}){
  return <button className="desk-tool" title={tip??label} aria-label={label} disabled={disabled} onClick={run}>
    {style!=="text"&&<Icon aria-hidden="true"/>}
    {style!=="icon"&&<span className={style==="both"?"tool-caption":""}>{label}</span>}
    {dirty&&<i className="dirty-dot" aria-hidden="true"/>}
  </button>;
}
