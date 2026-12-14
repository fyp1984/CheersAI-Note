import {useEffect,useState} from "react";
import {AlertCircle, CheckCircle2, Info} from "lucide-react";
export type Feedback={text:string;kind:"error"|"success"|"info"};
export function Notice({feedback}:{feedback:Feedback}){
  const Icon=feedback.kind==="error"?AlertCircle:feedback.kind==="success"?CheckCircle2:Info;
  return <div className={"notice "+feedback.kind} role={feedback.kind==="error"?"alert":"status"}>
    <Icon aria-hidden="true"/><span>{feedback.text}</span>
  </div>;
}
export function NumberField({value,min,max,step=1,onCommit}:{value:number;min:number;max:number;step?:number;onCommit:(v:number)=>void}){
  const [draft,setDraft]=useState(String(value));
  useEffect(()=>setDraft(String(value)),[value]);
  function commit(){
    const v=Number(draft);
    const next=!draft.trim()||!Number.isFinite(v)?value:
      Math.max(min,Math.min(max,Number((min+Math.round((v-min)/step)*step).toFixed(2))));
    setDraft(String(next));
    if(next!==value)onCommit(next);
  }
  return <input type="number" min={min} max={max} step={step} value={draft} onChange={e=>setDraft(e.currentTarget.value)}
    onBlur={commit} onKeyDown={e=>{if(e.key==="Enter")e.currentTarget.blur();}}/>;
}
