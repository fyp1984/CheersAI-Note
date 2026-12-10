// 音频播放（反馈 Q6）：单缓冲整段播放 + 拖动进度条 seek + 暂停/继续 + 变速。
// 用于录音完成后的整段回放（与块级点词回听互补）。
import { useCallback, useEffect, useRef, useState } from "react";

export function useAudioPlayback() {
  const ctx = useRef<AudioContext | null>(null);
  const buffer = useRef<AudioBuffer | null>(null);
  const node = useRef<AudioBufferSourceNode | null>(null);
  const startedAt = useRef(0);   // 播放起点（audio.currentTime）
  const offset = useRef(0);      // 起始偏移（秒）
  const speed = useRef(1);
  const raf = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0); // 秒

  useEffect(() => () => { stopNode(); void ctx.current?.close(); }, []);

  function stopNode() {
    cancelAnimationFrame(raf.current);
    if (node.current) { node.current.onended = null; try { node.current.stop(); } catch { /* noop */ } node.current.disconnect(); node.current = null; }
    setPlaying(false);
  }

  const tick = useCallback(() => {
    const a = ctx.current;
    if (!a || !buffer.current) return;
    const pos = offset.current + (a.currentTime - startedAt.current) * speed.current;
    setPosition(Math.min(pos, buffer.current.duration));
    raf.current = requestAnimationFrame(tick);
  }, []);

  /** 载入 PCM（i16 LE）为可播放缓冲。 */
  const load = useCallback((pcm: ArrayBuffer, sampleRate = 16000) => {
    const a = ctx.current ??= new AudioContext();
    const samples = new Int16Array(pcm);
    const buf = a.createBuffer(1, samples.length, sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < samples.length; i++) ch[i] = samples[i] / 32768;
    buffer.current = buf;
    setDuration(buf.duration);
    setPosition(0);
  }, []);

  const playFrom = useCallback((at: number) => {
    const a = ctx.current;
    if (!a || !buffer.current) return;
    stopNode();
    const src = a.createBufferSource();
    src.buffer = buffer.current;
    src.playbackRate.value = speed.current;
    src.connect(a.destination);
    src.onended = () => { if (node.current === src) { node.current = null; setPlaying(false); cancelAnimationFrame(raf.current); } };
    node.current = src;
    offset.current = Math.max(0, Math.min(at, buffer.current.duration));
    startedAt.current = a.currentTime;
    src.start(0, offset.current);
    setPlaying(true);
    raf.current = requestAnimationFrame(tick);
  }, [tick]);

  const toggle = useCallback(() => {
    if (playing) { offset.current = position; stopNode(); }
    else { void ctx.current?.resume(); playFrom(position >= duration ? 0 : position); }
  }, [playing, position, duration, playFrom]);

  const seek = useCallback((sec: number) => {
    setPosition(sec);
    if (playing) playFrom(sec); else offset.current = sec;
  }, [playing, playFrom]);

  const setRate = useCallback((r: number) => {
    speed.current = r;
    if (playing) playFrom(position);
  }, [playing, position, playFrom]);

  return { load, toggle, seek, setRate, playing, duration, position };
}
