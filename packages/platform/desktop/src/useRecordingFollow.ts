import { useEffect, useRef, type RefObject } from "react";
import type { EditorView } from "@codemirror/view";

// Each pane owns its pause state. Growth alone must never count as scrolling up.
export function useRecordingFollow(root:RefObject<HTMLDivElement>, view:RefObject<EditorView>,
  enabled:boolean, identity:string, content:string, transcriptEnd:number | undefined) {
  const follow = useRef<(() => void)[]>([]);
  useEffect(()=>{
    if(!enabled || !root.current)return;
    const cleanup: (()=>void)[]=[];
    const panes=root.current.querySelectorAll<HTMLElement>(".cm-scroller,.preview-host");
    for(const pane of panes){
      if(!pane.clientHeight)continue;
      let last=pane.scrollTop, paused=false, frame=0;
      const bottom=()=>pane.scrollHeight-pane.clientHeight-pane.scrollTop<=4;
      function scroll(){
        if(bottom()) paused=false;
        else if(pane.scrollTop<last-1)paused=true;
        last=pane.scrollTop;
      }
      function wheel(e:WheelEvent){
        if(e.deltaY<0 && pane.scrollTop>0)paused=true;
      }
      pane.addEventListener("scroll",scroll);
      pane.addEventListener("wheel",wheel,{passive:true});
      follow.current.push(()=>{
        cancelAnimationFrame(frame);
        // Let CodeMirror finish measuring wrapped and virtualized lines.
        frame=requestAnimationFrame(()=>{
          if(paused)return;
          const v=view.current;
          if(pane===v?.scrollDOM){
            const end=latest.current;
            if(end!==undefined && v.state.doc.length-end>120){
              const line=v.state.doc.lineAt(Math.min(end,v.state.doc.length));
              pane.scrollTop=v.lineBlockAt(line.to).bottom+32-pane.clientHeight;
            }else pane.scrollTop=pane.scrollHeight;
          }else{
            const reading=pane.querySelector(".reading");
            const tail=reading?reading.getBoundingClientRect().bottom-pane.getBoundingClientRect().top+pane.scrollTop:0;
            pane.scrollTop=tail && pane.scrollHeight-tail>160 ? tail+24-pane.clientHeight : pane.scrollHeight;
          }
          last=pane.scrollTop;
        });
      });
      cleanup.push(()=>{
        cancelAnimationFrame(frame);
        pane.removeEventListener("scroll",scroll);
        pane.removeEventListener("wheel",wheel);
      });
    }
    return ()=>{cleanup.forEach(fn=>fn());follow.current=[];};
  },[enabled,identity,root,view]);
  const latest=useRef(transcriptEnd);
  useEffect(()=>{
    latest.current=transcriptEnd;
    for(const run of follow.current)run();
  },[enabled,identity,content,transcriptEnd]);
}
