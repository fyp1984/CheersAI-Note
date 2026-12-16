import { useCallback, useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { punctuate } from "./transcriptPunctuation";
import { pendingQuestion } from "./questionActions";
import type { Block, Word } from "./useReplay";

type Event =
  | { kind:"policypause" }
  | { kind:"policylimit"; value:number }
  | { kind: "block"; value: Block }
  | { kind: "error"; value: string }
  | { kind: "quality"; value: string }
  | { kind: "aligned"; value: { id: string; words: Word[] } }
  | { kind: "stopped" };
export type RecordingState = "idle" | "starting" | "active" | "paused" | "stopping" | "interrupted";

export function useRecording(onTranscript: (text: string) => void) {
  const [state, setState] = useState<RecordingState>("idle");
  const [error, setError] = useState("");
  const [limit,setLimit]=useState(0);
  const [autoPaused,setAutoPaused]=useState(false);
  const [quality, setQuality] = useState<string[]>([]);
  const [seconds, setSeconds] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval>>();
  const generation = useRef(0);
  const busy = useRef(false);
  const finished = useRef<Promise<Block[]>>();
  const manual = useRef(false);
  const insert=useRef<(question:string)=>void>();
  const insertQuestion=useCallback((question:string)=>{
    if(!busy.current || manual.current || !insert.current || !question.trim() || /[\r\n]/.test(question))return false;
    insert.current(question);
    return true;
  },[]);
  const confirmed=useRef("");
  useEffect(() => () => { clearInterval(timer.current); generation.current++; }, []);
  const tick = () => { clearInterval(timer.current); timer.current = setInterval(() => setSeconds(s => s + 1), 1000); };

  const start = useCallback(async (existing: string, source:"mic"|"system"|"mix",mandarin=false,notePath?:string) => {
    if (busy.current) return;
    busy.current = true;
    manual.current = false;
    confirmed.current=existing;
    setSeconds(0);
    setLimit(0);setAutoPaused(false);
    setState("starting");
    setError("");
    setQuality([]);
    const id = ++generation.current;
    const blocks: Block[] = [];
    const clips = new Map<string,{block:Block; raw:string}>();
    const partial = new Map<string,string>();
    // Bind manual lines to the last confirmed block by identity. Its index
    // can change when a second speaker finalizes an earlier utterance.
    const questions=new Map<Block|undefined,string[]>();
    let displayed=false;
    const newline=existing.includes("\r\n")?"\r\n":"\n";
    const prefix=existing+(existing.endsWith("\n")?"":newline);
    const flush = (changed=true) => {
      if(changed){
        const rows=[...(questions.get(undefined)??[])];
        for(const b of blocks){
          rows.push(b.text);
          const after=questions.get(b);
          if(after)rows.push(...after);
        }
        confirmed.current=rows.length?prefix+rows.join(newline)+newline:existing;
      }
      const interim=Array.from(partial.values()).filter(Boolean);
      if(!displayed && confirmed.current===existing && !interim.length)return;
      displayed=true;
      onTranscript(interim.length?(confirmed.current===existing?prefix:confirmed.current)+interim.join(newline)+newline:confirmed.current);
    };
    insert.current=question=>{
      const anchor=blocks.at(-1);
      const after=questions.get(anchor)??[];
      after.push(pendingQuestion(question));
      questions.set(anchor,after);
      flush();
    };
    let ended = false;
    let started = false;
    try {
      const comps = await invoke<{ id:string; installed:boolean; reason:string|null }[]>("component_list");
      const asr = comps.find(c => c.id === "asr_pack");
      if (!asr?.installed) throw new Error(asr?.reason || "请在设置中安装本地转写组件");
      const channel = new Channel<Event>();
      finished.current = new Promise(resolve => {
        channel.onmessage = e => {
          if (generation.current !== id || ended) return;
          if(e.kind==="policylimit"){setLimit(e.value);return;}
          if(e.kind==="policypause"){
            if(!manual.current){clearInterval(timer.current);setAutoPaused(true);setState("paused");}
            return;
          }
          if (e.kind === "quality") {
            setQuality(prev => prev.includes(e.value) ? prev : [...prev, e.value]);
            return;
          }
          if (e.kind === "error") { setError(e.value); return; }
          if (e.kind === "stopped") {
            ended = true;
            clearInterval(timer.current);
            if (partial.size) setError("录音结束时存在未确认的转写，请核对原音");
            resolve(blocks);
            if (started && !manual.current) setState("interrupted");
            return;
          }
          if (e.kind === "aligned") {
            const clip = clips.get(e.value.id);
            if (clip) {
              const {block,raw}=clip;
              block.words=e.value.words;
              const text=punctuate(raw,block.words);
              if(text!==block.text){
                block.text=text;
                flush();
              }
            }
            return;
          }
          const b = e.value;
          if (!b.finalized) {
            const text=punctuate(b.text);
            if(partial.get(b.speaker)===text)return;
            if(text)partial.set(b.speaker,text);
            else partial.delete(b.speaker);
            flush(false);
            return;
          }
          // Re-delivery of an old clip must not clear a newer hypothesis.
          // Equal words in different clips are real speech and stay intact.
          if(b.clip_id && clips.has(b.clip_id))return;
          partial.delete(b.speaker);
          if (b.text.trim()) {
            const block={...b,text:punctuate(b.text,b.words)};
            if(b.clip_id)clips.set(b.clip_id,{block,raw:b.text});
            const previous=blocks.at(-1);
            blocks.push(block);
            if(previous && previous.anchor.start_ms>b.anchor.start_ms)
              blocks.sort((a,b) => a.anchor.start_ms - b.anchor.start_ms);
          }
          flush();
        };
      });
      await invoke("start_capture", { notePath,microphone:source!=="system", systemAudio:source!=="mic", mandarin, consent:true, events:channel });
      started=true;
      if(ended && generation.current===id) setState("interrupted");
      if (!ended && generation.current === id) { setSeconds(0); setState("active"); tick(); }
    } catch (e) {
      generation.current++;
      insert.current=undefined;
      busy.current = false;
      setState("idle");
      setError(String(e));
    }
  }, [onTranscript]);

  const changePause = async (paused:boolean) => {
    try {
      await invoke("pause_capture", { paused });
      if (!busy.current || manual.current) return;
      setAutoPaused(false);
      if (paused) clearInterval(timer.current); else tick();
      setState(paused ? "paused" : "active");
    } catch(e) { setError(String(e)); }
  };
  const stop = async () => {
    if (!finished.current || manual.current) throw new Error("没有可停止的录音");
    manual.current = true;
    setState("stopping");
    clearInterval(timer.current);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const hasAudio = await invoke<boolean | undefined>("stop_capture");
      // Only a native, explicit empty result can dismiss the session. An error
      // (or an older backend returning void) must leave pending audio recoverable.
      if (hasAudio === false) {
        generation.current++;
        insert.current=undefined;
        busy.current = false;
        finished.current = undefined;
        setState("idle");
        setQuality([]);
        setError("没有收到音频，请检查设备和权限后重新录音");
        return null;
      }
      const blocks=await Promise.race([finished.current, new Promise<never>((_,reject) => {
        timeout = setTimeout(() => reject(new Error("未收到录音结束事件，请检查音轨")), 10000);
      })]);
      insert.current=undefined;
      busy.current=false;
      setState("idle");
      return blocks;
    } catch(e){
      manual.current=false;
      setState("interrupted");
      throw e;
    } finally {
      clearTimeout(timeout);
    }
  };
  return {limit,autoPaused,insertQuestion,state,error,quality,seconds,confirmed,start,pause:()=>changePause(true),resume:()=>changePause(false),stop};
}
