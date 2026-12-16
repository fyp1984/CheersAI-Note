import {useLayoutEffect,useMemo,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {empty,type Timeline,type Source,type Turn} from "./Timeline";
import type {Block} from "./useReplay";
import {useAudioPlayback} from "./useAudioPlayback";

export const unlock=()=>invoke("set_storage_lock",{locked:false});

export function useTimeline(path:string|null){
  const playback=useAudioPlayback();
  const [data,setData]=useState<Timeline>(empty);
  const [source,setSource]=useState<Source>("mix");
  const [turns,setTurns]=useState<Turn[]>([]);
  const [error,setError]=useState("");
  const [loading,setLoading]=useState(false);
  const epoch=useRef(0);
  const [expanded,setExpanded]=useState(false);
  const [working,setWorking]=useState(false);
  const token=useMemo(()=>({path}),[path]);
  const active=useRef<typeof token>();
  const load=async (timeline:Timeline,track?:Source,at?:number)=>{
    if(!path || active.current!==token)return;
    epoch.current++;
    setWorking(false);
    playback.clear();
    setTurns([]);
    setData(timeline);
    setError("");
    setLoading(false);
    const selected=timeline.tracks.find(t=>t.source===(track??"mix"))??timeline.tracks[0];
    if(!selected) return;
    setSource(selected.source);
    setTurns(timeline.speakers?.[selected.source]??[]);
    playback.load({path,source:selected.source,rate:selected.rate,durationMs:timeline.durationMs});
    if(at!==undefined) playback.playFrom(at);
  };
  useLayoutEffect(()=>{
    active.current=token;
    const id=++epoch.current;
    playback.clear(); setExpanded(false); setData(empty); setError(""); setTurns([]); setLoading(false); setWorking(false);
    if(!path) return;
    setLoading(true);
    void (async()=>{
      try{
        const info=await invoke<Timeline>("replay_load",{path});
        if(id===epoch.current){
          await load(info??empty);
          if((info as Timeline & {recovered?:boolean})?.recovered)setError("已恢复中断前的录音分块，请核对末段和草稿");
        }
      }catch(e){if(id===epoch.current){setLoading(false);setError(String(e));}}
    })();
    return ()=>{active.current=undefined;epoch.current++;};
  },[token]);

  const changeCuts=async(cuts:number[])=>{
    const id=epoch.current;
    setWorking(true);
    try{
      const info=await invoke<Timeline>("replay_update",{path,cuts});
      if(id===epoch.current){setData(info);setExpanded(true);setError("");}
    }catch(e){if(id===epoch.current)setError(String(e));}
    finally{if(id===epoch.current)setWorking(false);}
  };
  const locate=(sec:number,b:Block)=>{
    const lane=b.speaker==="me"?"mic":"system";
    if(source!==lane && source!=="mix") void load(data,lane,sec);
    else playback.playFrom(sec);
  };
  async function identify(){
    const id=epoch.current;
    setWorking(true); setError("");
    try{
      const result=await invoke<Turn[]>("diarize",{path,source});
      if(id!==epoch.current)return;
      const info=await invoke<Timeline>("replay_update",{path,analysis:{source,durationMs:data.durationMs,turns:result}});
      if(id!==epoch.current)return;
      setData(info); setTurns(result); setExpanded(true);
      if(!result.length)setError("未检测到说话人");
    }catch(e){if(id===epoch.current)setError(String(e));}
    finally{if(id===epoch.current)setWorking(false);}
  }
  return {data,source,turns,expanded,setExpanded,working,identify,error,loading,load,playback,locate,changeCuts};
}
