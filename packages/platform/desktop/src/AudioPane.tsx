import { ChevronDown, ChevronUp } from "lucide-react";
import {useLayoutEffect,useRef,useState,type ReactNode} from "react";

const key="note.audioPane.height";
function restore(){
  try {const h=Number(localStorage.getItem(key));if(h>0 && Number.isFinite(h))return h;}catch{/* storage disabled */}
  return 164;
}
export function AudioPane({expanded,toggle,en,children}:{
  expanded:boolean;toggle:()=>void;en:boolean;children:ReactNode;
}){
  const pane=useRef<HTMLDivElement>(null);
  const drag=useRef<{y:number;h:number}>();
  const [wanted,setWanted]=useState(restore);
  const [max,setMax]=useState(164);
  useLayoutEffect(()=>{
    const node=pane.current!;
    const main=node.parentElement!.querySelector<HTMLElement>("main.main")!;
    const measure=()=>setMax(Math.floor((main.clientHeight+node.clientHeight)/2));
    const observer=new ResizeObserver(measure);
    observer.observe(main);observer.observe(node);measure();
    return ()=>observer.disconnect();
  },[]);
  const clamp=(h:number)=>Math.min(max,Math.max(80,Math.round(h)));
  const height=expanded?clamp(wanted):0;
  const resize=(h:number)=>{
    const next=clamp(h);
    setWanted(next);
    try{localStorage.setItem(key,String(next));}catch{/* session only */}
  };
  const action=expanded?(en?"Collapse segments":"收起分段"):(en?"Expand segments":"展开分段");
  return <>
    <div ref={pane} id="audio-regions" style={{height}} hidden={!expanded}>{expanded&&children}</div>
    <div className="audio-edge">
      <div className="audio-grip" role="separator" aria-orientation="horizontal" tabIndex={0}
        aria-label={en?"Audio segments":"音频分段"} aria-controls="audio-regions"
        aria-valuemin={0} aria-valuemax={max} aria-valuenow={height}
        aria-valuetext={expanded ? (en ? height+" pixels" : height+" 像素") : (en?"Collapsed":"已收起")}
        onDoubleClick={toggle}
        onPointerDown={e=>{
          if(e.button!==0)return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current={y:e.clientY,h:height};
        }}
        onPointerMove={e=>{
          const d=drag.current;
          if(!d||!e.currentTarget.hasPointerCapture(e.pointerId))return;
          const h=d.h+e.clientY-d.y;
          if(!expanded){if(h<6)return;toggle();}
          resize(h);
        }}
        onLostPointerCapture={()=>{drag.current=undefined;}}
        onKeyDown={e=>{
          if(e.key==="Enter"){if(!e.repeat)toggle();}
          else if(e.key==="Home" || (e.key==="ArrowUp" && height<=80)){
            if(expanded)toggle();
          }
          else if(["ArrowDown","ArrowUp","End"].includes(e.key)){
            if(!expanded)toggle();
            resize(e.key==="End"?max:height+(e.key==="ArrowDown"?16:-16));
          }else return;
          e.preventDefault();e.stopPropagation();
        }}/>
      <button type="button" aria-controls="audio-regions" aria-expanded={expanded}
        title={action} aria-label={action} onClick={toggle}>{expanded?<ChevronUp size={16} aria-hidden="true"/>:<ChevronDown size={16} aria-hidden="true"/>}</button>
    </div>
  </>;
}
