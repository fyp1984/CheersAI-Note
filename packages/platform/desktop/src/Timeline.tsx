import { useI18n } from "./i18n";
import {Play,X} from "lucide-react";
import type {Block} from "./useReplay";

export type Source = "mic" | "system" | "mix";
export type Timeline = {
  tracks:{source:Source;rate:number}[];
  durationMs:number;
  cuts:number[];
  blocks:Block[];
  speakers?:Partial<Record<Source,Turn[]>>;
};
export const empty:Timeline={tracks:[],durationMs:0,cuts:[],blocks:[]};
export const names={mic:"麦克风",system:"系统声",mix:"混音"};
export const namesEn={mic:"Microphone",system:"System audio",mix:"Mix"};
export type Turn = {speaker:number;start:number;end:number};

function clock(ms:number) {
  ms=Math.round(ms/10)*10;
  return Math.floor(ms/60000)+":"+((ms%60000)/1000).toFixed(2).padStart(5,"0");
}

export function Regions({timeline,source,play,changeCuts,turns}:{
  timeline:Timeline;source:Source;play:(from:number,to:number)=>void;
  changeCuts:(cuts:number[])=>void;turns:Turn[];
}) {
  const en = useI18n().locale === "en";
  const labels = en ? namesEn : names;
  const {blocks,cuts,durationMs}=timeline;
  const points=[0,...cuts,durationMs];
  const speakers=Array.from(new Set(turns.map(t=>t.speaker)));
  const segment = (from:number, to:number, label:string) => {
    const range = `${clock(from)} – ${clock(to)}`;
    const hint = en ? `Play ${label}, ${range}` : `播放${label}，${range}`;
    return <button title={hint} aria-label={hint} onClick={()=>play(from/1000,to/1000)}>
      <Play aria-hidden="true"/> {range}
    </button>;
  };
  return <div className="voice-regions">
    <div><strong>{en?"Manual splits":"手动切分"}</strong> {points.slice(1).map((to,i)=>{
      const merge = en ? `Merge adjacent segments at ${clock(to)}` : `合并 ${clock(to)} 处的相邻片段`;
      return <span key={to}>{segment(points[i],to,labels[source])}
        {i<cuts.length && <button title={merge} aria-label={merge} onClick={()=>changeCuts(cuts.filter(c=>c!==to))}><X aria-hidden="true"/></button>}
      </span>;
    })}</div>
    {speakers.map(id=>{
      const speaker = en ? `Speaker ${id+1}` : `说话人 ${id+1}`;
      return <div key={id}><strong>{speaker}</strong> {turns.filter(t=>t.speaker===id).map((t,i)=>
        <span key={i}>{segment(t.start*1000,t.end*1000,speaker)}</span>)}</div>;
    })}
    {blocks.map((b,i)=>{
      const lane=b.speaker==="me"?"mic":"system";
      if(source!=="mix" && lane!==source) return null;
      const level=b.words?.length ? (en?"Word-level":"词级") : (en?"Sentence-level":"句级");
      const label=`${clock(b.anchor.start_ms)} · ${labels[lane]} · ${level}`;
      const hint=(en?"Play ":"播放 ")+label+" – "+clock(b.anchor.end_ms);
      return <div key={b.clip_id??i}><button title={hint} aria-label={hint} onClick={()=>play(b.anchor.start_ms/1000,b.anchor.end_ms/1000)}>
        <Play aria-hidden="true"/> {label}</button> {b.text}</div>;
    })}
  </div>;
}
