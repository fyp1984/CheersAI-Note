import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export type Word = { text: string; start_ms: number; end_ms: number; confidence: number };
export type Block = { speaker: "me" | "them"; anchor: { start_ms: number; end_ms: number };
  text: string; finalized: boolean; clip_id: string | null; words?: Word[] };

export function useReplay(blocks: Block[], report: (message: string) => void) {
  const clips = useRef(blocks);
  clips.current = blocks;
  const ctx = useRef<AudioContext | null>(null);
  const source = useRef<AudioBufferSourceNode | null>(null);
  const epoch = useRef(0);
  const frame = useRef(0);
  const delay = useRef<ReturnType<typeof setTimeout>>();
  const [cursor, setCursor] = useState<{id: string; ms: number} | null>(null);
  const [speed, setSpeed] = useState(1);
  const [skip, setSkip] = useState(true);
  const controls = useRef({speed, skip});
  controls.current = {speed, skip};

  function stop() {
    epoch.current++;
    cancelAnimationFrame(frame.current);
    clearTimeout(delay.current);
    if (source.current) {
      source.current.onended = null;
      source.current.stop();
      source.current.disconnect();
      source.current = null;
    }
    setCursor(null);
  }
  useEffect(() => () => { stop(); void ctx.current?.close(); ctx.current = null; }, []);

  async function play(block: Block, at = block.anchor.start_ms) {
    stop();
    if (!block.clip_id) return;
    const id = block.clip_id;
    const turn = epoch.current;
    try {
      const audio = ctx.current ??= new AudioContext();
      const [, raw] = await Promise.all([audio.resume(), invoke<ArrayBuffer>("replay_pcm", {id})]);
      if (turn !== epoch.current) return;
      const samples = new Int16Array(Array.isArray(raw) ? Uint8Array.from(raw).buffer : raw);
      const buffer = audio.createBuffer(1, samples.length, 16000);
      const channel = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768;
      const node = audio.createBufferSource();
      source.current = node;
      node.buffer = buffer;
      const rate = controls.current.speed;
      node.playbackRate.value = rate;
      node.connect(audio.destination);
      const offset = Math.max(0, (at - block.anchor.start_ms) / 1000);
      const start = audio.currentTime;
      const tick = () => {
        if (turn !== epoch.current) return;
        setCursor({id, ms: at + Math.round((audio.currentTime - start) * 1000 * rate)});
        frame.current = requestAnimationFrame(tick);
      };
      node.onended = () => {
        if (turn !== epoch.current) return;
        cancelAnimationFrame(frame.current);
        node.disconnect();
        source.current = null;
        setCursor(null);
        const next = clips.current.find(b => b.speaker === block.speaker && b.clip_id
          && b.anchor.start_ms >= block.anchor.end_ms && b.clip_id !== id);
        if (next) delay.current = setTimeout(() => {
          if (turn === epoch.current) void play(next);
        }, controls.current.skip ? 0 : (next.anchor.start_ms - block.anchor.end_ms) / rate);
      };
      node.start(0, offset);
      tick();
    } catch (e) {
      if (turn === epoch.current) { stop(); report(String(e)); }
    }
  }
  return {play, stop, cursor, speed, skip, setSkip, changeSpeed(value: number) {
    controls.current.speed = value;
    setSpeed(value);
    const block = clips.current.find(b => b.clip_id === cursor?.id);
    if (cursor && block) void play(block, cursor.ms);
  }};
}
