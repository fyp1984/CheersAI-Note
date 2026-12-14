import { useCallback, useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { pendingQuestion } from "./questionActions";
import type { Block, Word } from "./useReplay";

type Event =
  | { kind: "block"; value: Block }
  | { kind: "error"; value: string }
  | { kind: "quality"; value: string }
  | { kind: "aligned"; value: { id: string; words: Word[] } }
  | { kind: "stopped" };
export type RecordingState = "idle" | "starting" | "active" | "paused" | "stopping" | "interrupted";

export function useRecording(onTranscript: (text: string) => void) {
  const [state, setState] = useState<RecordingState>("idle");
  const [error, setError] = useState("");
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

  const start = useCallback(async (existing: string, source:"mic"|"system"|"mix",mandarin=false) => {
    if (busy.current) return;
    busy.current = true;
    manual.current = false;
    confirmed.current=existing;
    setSeconds(0);
    setState("starting");
    setError("");
    setQuality([]);
    const id = ++generation.current;
    const blocks: Block[] = [];
    const partial = new Map<string,string>();
    // Bind manual lines to the last confirmed block by identity. Its index
    // can change when a second speaker finalizes an earlier utterance.
    const questions=new Map<Block|undefined,string[]>();
    let displayed=false;
    const newline=existing.includes("\r\n")?"\r\n":"\n";
    const prefix=existing+(existing.endsWith("\n")?"":newline);
    const flush = () => {
      const rows=[...(questions.get(undefined)??[])];
      for(const b of blocks){
        rows.push(b.text);
        const after=questions.get(b);
        if(after)rows.push(...after);
      }
      confirmed.current=rows.length?prefix+rows.join(newline)+newline:existing;
      const interim=Array.from(partial.values()).filter(Boolean);
      if(!displayed && !rows.length && !interim.length)return;
      displayed=true;
      onTranscript(interim.length?(rows.length?confirmed.current:prefix)+interim.join(newline)+newline:confirmed.current);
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
          if (e.kind === "quality") {
            setQuality(prev => prev.includes(e.value) ? prev : [...prev, e.value]);
            return;
          }
          if (e.kind === "error") { setError(e.value); return; }
          if (e.kind === "stopped") {
            ended = true;
            clearInterval(timer.current);
            if (partial.size) setError("录音结束时存在未确认的转写，请核对原音");
            flush();
            resolve(blocks);
            if (started && !manual.current) setState("interrupted");
            return;
          }
          if (e.kind === "aligned") {
            const b = blocks.find(b => b.clip_id === e.value.id);
            if (b) b.words = e.value.words;
            return;
          }
          const b = e.value;
          if (b.finalized) {
            partial.delete(b.speaker);
            if (b.text.trim()) blocks.push(b);
            blocks.sort((a,b) => a.anchor.start_ms - b.anchor.start_ms);
          } else partial.set(b.speaker,b.text);
          flush();
        };
      });
      await invoke("start_capture", { microphone:source!=="system", systemAudio:source!=="mic", mandarin, consent:true, events:channel });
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
  return {insertQuestion,state,error,quality,seconds,confirmed,start,pause:()=>changePause(true),resume:()=>changePause(false),stop};
}
