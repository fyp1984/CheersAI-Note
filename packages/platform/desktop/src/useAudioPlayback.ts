import {useCallback,useLayoutEffect,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import type {Source} from "./Timeline";

type Track = {path:string; source:Source; rate:number; durationMs:number};
type Segment = {node:AudioBufferSourceNode; when:number; from:number; to:number};
type Session = {queue:Segment[]; frame:number; timer?:number};
const windowMs=5000;

function release({node}:Segment) {
  node.onended=null;
  node.stop();
  node.disconnect();
  node.buffer?.getChannelData(0).fill(0);
}

export function useAudioPlayback() {
  const ctx=useRef<AudioContext|null>(null);
  const track=useRef<Track>();
  const speed=useRef(1);
  const cursor=useRef(0);
  const end=useRef<number>();
  const session=useRef<Session>();
  const [playing,setPlaying]=useState(false);
  const [duration,setDuration]=useState(0);
  const [position,setPosition]=useState(0);
  const [error,setError]=useState("");

  const move=useCallback((sec:number)=>{
    cursor.current=sec;
    setPosition(sec);
  },[]);
  const stop=useCallback(()=>{
    const run=session.current;
    if(!run)return;
    session.current=undefined;
    clearTimeout(run.timer);
    cancelAnimationFrame(run.frame);
    run.queue.forEach(release);
    run.queue.length=0;
    setPlaying(false);
  },[]);
  const clear=useCallback(()=>{
    stop();
    track.current=undefined;
    end.current=undefined;
    setDuration(0); move(0); setError("");
  },[move,stop]);
  useLayoutEffect(()=>()=>{clear(); void ctx.current?.close(); ctx.current=null;},[clear]);

  const load=useCallback((info:Track)=>{
    clear();
    if(!(info.rate>0 && info.durationMs>0)){
      setError("无有效音频，请检查录音设备和文件");
      return;
    }
    track.current=info;
    setDuration(info.durationMs/1000);
  },[clear]);

  const begin=useCallback((at:number,until?:number,scrubbing=false)=>{
    const info=track.current;
    if(!info)return;
    stop();
    const {path,source,rate,durationMs}=info;
    let next=Math.max(0,Math.round(at*1000));
    const limit=Math.min(durationMs,Math.round((until??durationMs/1000)*1000));
    end.current=undefined;
    if(!(next<limit)){setError("定位超出当前音轨");return;}
    end.current=until;
    const run:Session={queue:[],frame:0};
    session.current=run;
    const factor=speed.current;
    move(next/1000); setPlaying(true); setError("");

    const fail=(e:unknown)=>{
      if(session.current!==run)return;
      stop(); setError(String(e));
    };
    const start=async()=>{
      const audio=ctx.current??=new AudioContext();
      if(audio.state!=="running")await audio.resume();
      if(session.current!==run)return;
      const tick=()=>{
        if(session.current!==run)return;
        for(const part of run.queue){
          if(audio.currentTime<part.when)break;
          move(Math.min(part.to,part.from+(audio.currentTime-part.when)*factor));
        }
        run.frame=requestAnimationFrame(tick);
      };
      tick();

      // One IPC at a time. Schedule the successor on the audio clock before
      // onended, which may arrive late when the UI thread is busy.
      let reading=false;
      const fill=async()=>{
        if(reading)return;
        reading=true;
        try{
          while(session.current===run && run.queue.length<2 && next<limit){
            const startMs=next,endMs=Math.min(limit,next+windowMs);
            const raw=await invoke<ArrayBuffer|number[]>("replay_audio",{path,source,startMs,endMs});
            let buffer:AudioBuffer;
            try{
              if(session.current!==run)return;
              const bytes=Array.isArray(raw)?raw.length:raw.byteLength;
              const count=Math.floor(endMs*rate/1000)-Math.floor(startMs*rate/1000);
              if(!count || bytes!==count*2)throw Error("无有效音频，请检查录音设备和文件");
              buffer=audio.createBuffer(1,count,rate);
              const channel=buffer.getChannelData(0);
              // WebKit can deliver a plain byte array instead of ArrayBuffer.
              const pcm=Array.isArray(raw)?Uint8Array.from(raw).buffer:raw;
              const samples=new Int16Array(pcm);
              for(let i=0;i<count;i++)channel[i]=samples[i]/32768;
              if(Array.isArray(raw))samples.fill(0);
            }finally{
              if(Array.isArray(raw))raw.fill(0);
              else new Uint8Array(raw).fill(0);
            }
            const node=audio.createBufferSource();
            node.buffer=buffer;
            node.playbackRate.value=factor;
            node.connect(audio.destination);
            const prev=run.queue.at(-1);
            const when=Math.max(audio.currentTime,prev?prev.when+(prev.to-prev.from)/factor:0);
            const part={node,when,from:startMs/1000,to:endMs/1000};
            node.onended=()=>{
              if(session.current!==run)return;
              run.queue.splice(run.queue.indexOf(part),1);
              release(part);
              if(!run.queue.length)move(part.to);
              if(!run.queue.length && next===limit){
                end.current=undefined;
                stop();
              }else void fill();
            };
            node.start(when);
            run.queue.push(part);
            next=endMs;
          }
        }catch(e){fail(e);}
        finally{reading=false;}
      };
      await fill();
    };
    // Stop immediately while dragging, but only read the last requested window.
    if(scrubbing)run.timer=window.setTimeout(()=>void start().catch(fail),60);
    else void start().catch(fail);
  },[move,stop]);

  const playFrom=useCallback((at:number,until?:number)=>begin(at,until),[begin]);
  const toggle=()=>{
    if(session.current)stop();
    else playFrom(cursor.current>=duration?0:cursor.current,end.current);
  };
  const seek=(sec:number)=>{
    const at=Math.max(0,Math.min(duration,sec));
    end.current=undefined;
    move(at);
    if(session.current){if(at===duration)stop();else begin(at,undefined,true);}
  };
  const setRate=(rate:number)=>{
    if(!Number.isFinite(rate)||rate<=0)return;
    speed.current=rate;
    if(session.current)playFrom(cursor.current,end.current);
  };
  return {load,clear,toggle,seek,setRate,playFrom,playing,duration,position,error};
}
