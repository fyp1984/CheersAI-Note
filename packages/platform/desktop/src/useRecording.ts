// 录音接线（D-026 + 反馈）：start/pause/resume/stop；暂停后继续在原内容上追加，不清空。
import { useCallback, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { useReplay, type Block, type Word } from "./useReplay";

type Event =
  | { kind: "block"; value: Block }
  | { kind: "error"; value: string }
  | { kind: "aligned"; value: { id: string; words: Word[] } }
  | { kind: "stopped" };

export type RecordingState = "idle" | "starting" | "active" | "paused" | "stopping";

export function useRecording(onTranscript: (text: string) => void) {
  const [state, setState] = useState<RecordingState>("idle");
  const [error, setError] = useState("");
  const [seconds, setSeconds] = useState(0);
  const blocks = useRef<Block[]>([]);
  const replay = useReplay([], () => undefined);
  const [lines, setLines] = useState<{ text: string; start: number }[]>([]);
  const timer = useRef<ReturnType<typeof setInterval>>();
  const gen = useRef(0);
  const partial = useRef("");
  // 会话累计文本：暂停/继续时保留，只有全新开始才清空。
  const committed = useRef<string>("");

  const flush = useCallback(() => {
    setLines(blocks.current.map((b) => ({ text: b.text, start: b.anchor.start_ms })));
    const parts = blocks.current.map((b) => b.text);
    if (partial.current.trim()) parts.push(partial.current);
    const session = parts.join("\n");
    onTranscript((committed.current ? committed.current + "\n" : "") + session);
  }, [onTranscript]);

  const beginCapture = useCallback(async (consent: boolean, microphone: boolean) => {
    const id = ++gen.current;
    setError("");
    setState("starting");
    try {
      blocks.current = [];
      partial.current = "";
      const channel = new Channel<Event>();
      channel.onmessage = (e) => {
        if (gen.current !== id) return;
        if (e.kind === "stopped") { setState("idle"); flush(); return; }
        if (e.kind === "error") { setError(e.value); return; }
        if (e.kind === "aligned") {
          blocks.current = blocks.current.map((b) => (b.clip_id === e.value.id ? { ...b, words: e.value.words } : b));
          flush();
          return;
        }
        if (e.value.finalized) { blocks.current = [...blocks.current, e.value]; partial.current = ""; flush(); }
        else { partial.current = e.value.text; flush(); }
      };
      await invoke<number>("start_capture", { microphone, consent, events: channel });
      if (gen.current !== id) return;
      setState("active");
      timer.current = setInterval(() => setSeconds((s) => s + 1), 1000);
    } catch (e) {
      setState("idle");
      setError(String(e));
    }
  }, [flush]);

  /** 全新开始：清空此前所有内容。 */
  const start = useCallback(async (consent: boolean, microphone: boolean) => {
    const comps = await invoke<{ id: string; installed: boolean; reason: string | null }[]>("component_list").catch(() => []);
    const asr = comps.find((c) => c.id === "asr_pack");
    if (!asr?.installed) { setState("idle"); setError(asr?.reason ?? "转写组件未就绪，请在设置中指定本地资源或下载安装"); return; }
    // 不清空 committed：若调用方已 seed 既有内容，则在其后追加。
    await beginCapture(consent, microphone);
  }, [beginCapture]);

  /** 暂停：保留已转写内容，停止采集。 */
  const pause = useCallback(async () => {
    if (state !== "active") return;
    try { await invoke("pause_capture", { paused: true }); } catch (e) { setError(String(e)); }
    clearInterval(timer.current);
    // 把当前会话已出字固定进 committed，继续录音时在其后追加。
    setLines(blocks.current.map((b) => ({ text: b.text, start: b.anchor.start_ms })));
    const parts = blocks.current.map((b) => b.text);
    if (partial.current.trim()) parts.push(partial.current);
    const session = parts.join("\n");
    if (session.trim()) committed.current = (committed.current ? committed.current + "\n" : "") + session;
    blocks.current = []; partial.current = "";
    setState("paused");
  }, [state]);

  /** 继续：在已固定内容基础上追加，不重启采集设备（若设备仍在则直接续播）。 */
  const resume = useCallback(async () => {
    if (state !== "paused") return;
    try {
      await invoke("pause_capture", { paused: false });
      setState("active");
      timer.current = setInterval(() => setSeconds((s) => s + 1), 1000);
    } catch {
      // 设备已释放：重新开始采集（不清空 committed）
      await beginCapture(true, true);
    }
  }, [state, beginCapture]);

  const stop = useCallback(async () => {
    setState("stopping");
    clearInterval(timer.current);
    try { await invoke("stop_capture"); } catch (e) { setError(String(e)); }
    setState("idle");
    committed.current = "";
  }, []);

  /** 录音前注入已有正文，录音在其后追加（不清空原内容）。 */
  const seed = useCallback((existing: string) => { committed.current = existing.trim(); }, []);

  return { state, error, seconds, lines, seed, start, pause, resume, stop, replay };
}
