import { useCallback, useEffect, useRef, useState } from "react";

export function useAudioPlayback() {
  const ctx = useRef<AudioContext | null>(null);
  const buffer = useRef<AudioBuffer | null>(null);
  const node = useRef<AudioBufferSourceNode | null>(null);
  const speed = useRef(1);
  const raf = useRef(0);
  const end = useRef<number>();
  const [playing,setPlaying] = useState(false);
  const [duration,setDuration] = useState(0);
  const [position,setPosition] = useState(0);
  const [error,setError] = useState("");

  const stop = useCallback(() => {
    cancelAnimationFrame(raf.current);
    const src = node.current;
    if (src) { src.onended = null; src.stop(); src.disconnect(); node.current = null; }
    setPlaying(false);
  },[]);
  const clear = useCallback(() => {
    stop(); buffer.current?.getChannelData(0).fill(0); buffer.current = null; end.current = undefined;
    setDuration(0); setPosition(0); setError("");
  },[stop]);
  useEffect(() => () => { stop(); void ctx.current?.close(); ctx.current = null; },[stop]);

  const load = useCallback(async (raw:ArrayBuffer | number[], rate:number) => {
    // macOS WebKit may serialize raw Tauri IPC to a plain array of bytes.
    const pcm=Array.isArray(raw) ? Uint8Array.from(raw).buffer : raw;
    clear();
    if (!pcm.byteLength || pcm.byteLength % 2 || !rate) throw new Error("无有效音频，请检查录音设备和文件");
    const first=!ctx.current;
    const a = ctx.current ??= new AudioContext();
    const samples = new Int16Array(pcm);
    const buf = a.createBuffer(1,samples.length,rate);
    const ch = buf.getChannelData(0);
    for (let i=0;i<samples.length;i++) ch[i]=samples[i]/32768;
    buffer.current=buf;
    // Prepare WebKit audio output while loading, not in the word-click handler.
    // A browser that requires user activation must still let the user click Play.
    if(first||a.state!=="running"){
      const warm=a.createBufferSource();
      warm.buffer=a.createBuffer(1,128,a.sampleRate);
      warm.connect(a.destination);
      const ready=new Promise<void>(done=>{warm.onended=()=>{warm.disconnect();done();};});
      warm.start();
      if(a.state!=="running")void a.resume().catch(()=>undefined);
      await Promise.race([ready,new Promise<void>(res=>setTimeout(res,750))]);
      if(buffer.current!==buf)return;
    }
    setDuration(buf.duration);
    if (!samples.some(v=>v!==0)) setError("此轨全为静音，请检查输入设备或切换音轨");
  },[clear]);

  const playFrom = useCallback((at:number, until?:number) => {
    const a = ctx.current, buf = buffer.current;
    if (!a || !buf) return;
    stop();
    const from = Math.max(0,at), to = Math.min(until ?? buf.duration,buf.duration);
    if (!(from < to)) { setError("定位超出当前音轨"); return; }
    end.current = until;
    const src = a.createBufferSource();
    const rate = speed.current;
    src.buffer=buf; src.playbackRate.value=rate;
    src.connect(a.destination); node.current=src;
    src.onended=()=>{
      if (node.current===src) {
        cancelAnimationFrame(raf.current); src.disconnect(); node.current=null;
        end.current=undefined; setPlaying(false); setPosition(to);
      }
    };
    const start=a.currentTime;
    setPosition(from);
    if(a.state!=="running")void a.resume().catch(e=>{ if(node.current===src){ stop(); setError(String(e)); } });
    src.start(0,from,to-from);
    setPlaying(true);
    const tick=()=>{
      if (node.current!==src) return;
      setPosition(Math.min(to,from+(a.currentTime-start)*rate));
      raf.current=requestAnimationFrame(tick);
    };
    raf.current=requestAnimationFrame(tick);
  },[stop]);
  const toggle=()=>playing ? stop() : playFrom(position>=duration ? 0 : position,end.current);
  const seek=(sec:number)=>{
    const at=Math.max(0,Math.min(duration,sec));
    end.current=undefined;
    setPosition(at);
    if(playing) { if(at===duration) stop(); else playFrom(at); }
  };
  const setRate=(rate:number)=>{ speed.current=rate; if(playing) playFrom(position,end.current); };
  return {load,clear,toggle,seek,setRate,playFrom,playing,duration,position,error};
}
