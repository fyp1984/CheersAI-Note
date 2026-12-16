import { FeedbackDialog, FeedbackButton } from "./Feedback";
import {GuideLink} from "./Dictionary";
import {Pop,Notices,InputCheck} from "./RecordingControls";
import {FirstSteps} from "./FirstSteps";
import {LoginPanel,type Account} from "./LoginPanel";
import {AiLedger} from "./AiLedger";
import {AgentSkills} from "./AgentSkills";
import {PolicyPreview} from "./PolicyPreview";
import {applyQuestion,type QuestionAction} from "./questionActions";
import {useUpdates, UpdatePanel, type Updates} from "./UpdatePanel";
import {LibrarySettings, SourcePicker, useSources, type Hit} from "./QuestionSources";

import {NumberField} from "./FormField";
import {ModelPanel} from "./ModelPanel";
import {message} from "./messages";
import {CommandPalette} from "./CommandPalette";
import {FilePlus2,FolderOpen,Save,NotebookPen,MessagesSquare,ListChecks,AlignLeft,PanelRight,PanelLeft,Copy,X,Command,Mic,Pause,Play,Square,Scissors,Users,Download,LockKeyhole,AudioLines,ShieldCheck} from "lucide-react";
import {ToolStrip,Tool,settingIcons} from "./DesktopTools";
import {useDialogFocus} from "./useDialogFocus";
import config from "../src-tauri/tauri.conf.json";
import { RecordingSecurity, useRecordingSecurity, type SecurityProps } from "./RecordingSecurity";
import {AudioPane} from "./AudioPane";
import {Copilot, sections, questionText} from "./Reading";
// CheersAI Note 主界面（PRD v0.5 / DESIGN.md）。
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as tauriOpen, save as tauriSave } from "@tauri-apps/plugin-dialog";
import Editor, { MEETING_TEMPLATE, type ViewMode } from "./Editor";
import { applyTheme, loadTheme, saveTheme, type ThemeConfig } from "./theme";
import { PRIVACY_SUMMARY, PRIVACY_FULL, PRIVACY_SUMMARY_EN, PRIVACY_FULL_EN } from "./privacy-policy";
import { marked } from "marked";
import logoUrl from "./assets/cheersai-logo.png";
import { useRecording } from "./useRecording";
import { useTimeline, unlock } from "./useTimeline";
import { Regions, names, namesEn, type Source, type Timeline } from "./Timeline";
import type { Block } from "./useReplay";
import FileTree, { type TreeNode } from "./FileTree";
import { I18nContext, makeI18n, useI18n, LOCALES, type Locale } from "./i18n";

type Theme = ThemeConfig & { buttonStyle: "icon" | "text" | "both" };
const DEFAULT_EXTRA = { buttonStyle: "both" as const };

const isTauri = () => !!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
async function openDialog(opts?: Record<string, unknown>): Promise<string | null> {
  if (!isTauri()) return null;
  const r = await tauriOpen(opts as never);
  return typeof r === "string" ? r : null;
}
async function saveDialog(opts?: Record<string, unknown>): Promise<string | null> {
  if (!isTauri()) return null;
  const r = await tauriSave(opts as never);
  return typeof r === "string" ? r : null;
}

function writeSection(content: string, heading: string, body: string): string {
  const section=sections(content).find(s=>s.name===heading);
  if(!section)return content+"\n## "+heading+"\n\n"+body+"\n";
  const value=heading==="原文转写"?body:"\n\n"+body+"\n";
  return content.slice(0,section.from)+value+content.slice(section.to);
}

// 应用内输入弹窗（替代 window.prompt，Tauri 下后者返回 null）
function Prompt({ title, initial, onOk, onCancel }: { title: string; initial?: string; onOk: (v: string) => void; onCancel: () => void }) {
  const { tr } = useI18n();
  const [v, setV] = useState(initial ?? "");
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  return (
    <div className="modal" onClick={onCancel}>
      <div className="modal-box prompt-box" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head"><h2>{title}</h2></div>
        <input ref={ref} value={v} onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && v.trim()) onOk(v.trim()); if (e.key === "Escape") onCancel(); }} />
        <div className="prompt-actions"><button onClick={onCancel}>{tr("取消")}</button><button className="primary" disabled={!v.trim()} onClick={() => v.trim() && onOk(v.trim())}>{tr("确定")}</button></div>
      </div>
    </div>
  );
}

function About() {
  const { tr } = useI18n();
  return (
    <div className="about">
      <div className="about-hero">
        <img className="about-logo" src={logoUrl} alt="CheersAI Note" />
        <div>
          <h1>CheersAI Note</h1>
          <p className="muted">{tr("对话现场的提问副驾 —— 记得下，问得深。")}</p>
        </div>
      </div>
      <h3>{tr("产品介绍")}</h3>
      <p>{tr("CheersAI Note 是一款面向现场对话的本地优先笔记工具。它把双通道采集、实时转写、词级回听、清单体笔记做扎实，同时在对话进行中基于现场内容推问题、给依据，把「问与想」的能力还给人。")}</p>
      <p>{tr("音频不出本机，文本经 CheersAI Vault 脱敏后才调用模型；笔记为本地 Markdown，兼容 Obsidian。")}</p>
      <h3>{tr("隐私承诺")}</h3>
      <p>{tr("详见文件底部「隐私政策」。")}</p>
    </div>
  );
}

export default function App() {
  useDialogFocus();
  const updates=useUpdates();
  const [viewport,setViewport]=useState(window.innerWidth);
  useEffect(()=>{
    const update=()=>setViewport(window.innerWidth);
    window.addEventListener("resize",update);
    return ()=>window.removeEventListener("resize",update);
  },[]);
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [activeRel, setActiveRel] = useState<string | null>(null);
  const [content, setContent] = useState<string>(MEETING_TEMPLATE);
  const [dirty, setDirty] = useState(false);
  const [theme, setTheme] = useState<Theme | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("notes");
  const [showSettings, setShowSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("appearance");
  const [locale, setLocale] = useState<Locale>("zh-CN");
  const [showPalette, setShowPalette] = useState(false);
  const [toast, setToast] = useState("");
  const [storageRevision, setStorageRevision] = useState(0);
  const [showLogin, setShowLogin] = useState(false);
  const [showPrivacy, setShowPrivacy] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [loginState,setLoginState]=useState<Account>({kind:"anonymous"});
  useEffect(()=>{
    let current=true;
    let denied=false;
    const sync=()=>{if(denied)return;void invoke<Account>("login_state").then(state=>{if(current&&state)setLoginState(state)}).catch(e=>{if(String(e)==="KEYCHAIN")denied=true;if(current)setLoginState(prev=>prev.expires_at&&prev.expires_at<=Date.now()/1000?{kind:"anonymous"}:prev);});};
    sync();
    const timer=setInterval(sync,60000);
    return ()=>{current=false;clearInterval(timer);};
  },[loginState.kind]);

  const [menuOpen, setMenuOpen] = useState<string | null>(null);
  const [askNew, setAskNew] = useState(false);
  const [busy, setBusy] = useState("");
  const [splash, setSplash] = useState(true);
  const [copilot,setCopilot]=useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(240);
  const [absPath, setAbsPath] = useState("");
  const docRef=useRef(activeRel); docRef.current=activeRel;
  const contentRef = useRef(content); contentRef.current = content;

  const security=useRecordingSecurity();
  const [confirmExport,setConfirmExport]=useState(false);
  const [exporting,setExporting]=useState(false);
  const timeline = useTimeline(security.locked ? null : activeRel);
  const { playback } = timeline;
  const [savingAudio,setSavingAudio] = useState(false);
  const [pending,setPending] = useState<Block[]|null>(null);
  const [saveError,setSaveError] = useState("");
  const recordingLock = useRef(false);
  const [mandarin,setMandarin]=useState(false);
  const [testing,setTesting]=useState(false);
  const [inputSource,setInputSource]=useState<Source>("mix");
  const recording = useRecording((text) => { contentRef.current = writeSection(contentRef.current, "原文转写", text); setContent(contentRef.current); setDirty(true); });

  useEffect(() => { void loadTheme().then((t) => { const ext = { ...DEFAULT_EXTRA, ...(t as Theme) }; setTheme(ext); applyTheme(ext); }); void refresh(); void invoke<string | null>("locale_get").then((v) => { if (v === "en" || v === "zh-CN") setLocale(v); }).catch(() => undefined); }, []);
  useEffect(()=>{document.documentElement.lang=locale;},[locale]);
  useEffect(()=>{
    if(theme?.mode!=="system")return;
    const query=window.matchMedia("(prefers-color-scheme: dark)");
    const sync=()=>applyTheme(theme);
    query.addEventListener("change",sync);
    return ()=>query.removeEventListener("change",sync);
  },[theme]);
  const sourceNames=locale==="en"?namesEn:names;
  const i18n = makeI18n(locale);
  const T = (zh: string) => i18n.tr(zh);
  function changeLocale(l: Locale) { setLocale(l); void invoke("locale_set", { locale: l }).catch(() => undefined); }
  // 启动页：展示 slogan 约 1.4s 后进入主界面（有真实加载时稍长，避免闪烁）。
  useEffect(() => { const t = setTimeout(() => setSplash(false), 1400); return () => clearTimeout(t); }, []);
  const refresh = useCallback(async () => { try { setTree(await invoke<TreeNode[]>("note_tree")); } catch { /* preview */ } }, []);
  const toastTimer=useRef<number>();
  const flash = useCallback((m: string) => {
    clearTimeout(toastTimer.current);
    setToast(m);
    toastTimer.current=window.setTimeout(()=>setToast(""),4500);
  }, []);
  useEffect(()=>{
    const notify=(e:Event)=>flash((e as CustomEvent<string>).detail);
    window.addEventListener("note-feedback",notify);
    return ()=>{window.removeEventListener("note-feedback",notify);clearTimeout(toastTimer.current)};
  },[flash]);

  const save = useCallback(async () => {
    if (!activeRel) { flash(T("请先新建或打开笔记")); return; }
    if (!dirty) { flash(T("已是最新")); return; }
    try { await invoke("note_save", { path: activeRel, content: contentRef.current }); setDirty(false); void invoke("draft_clear", { key: activeRel }).catch(() => undefined); flash(T("已保存")); void refresh(); } catch (e) { flash(String(e)); }
  }, [activeRel, dirty, flash, refresh]);

  const createNote = useCallback(async (title: string) => {
    if (recordingLock.current) { flash("请先停止并保存当前录音"); return; }
    setAskNew(false);
    try { const meta = await invoke<{ rel: string; path: string }>("note_new", { title, dir: null }); await refresh(); setActiveRel(meta.rel); setAbsPath(meta.path); setContent(await invoke<string>("note_open", { path: meta.rel })); setDirty(false); flash(T("已新建")); } catch (e) { flash(String(e)); }
  }, [flash, refresh]);

  const openNote = useCallback(async (rel: string) => {
    if (recordingLock.current) { flash("请先停止并保存当前录音"); return; }
    try {
      const disk = await invoke<string>("note_open", { path: rel });
      // 崩溃恢复：若有未清草稿且与磁盘不同，优先草稿并提示。
      let c = disk; let recovered = false;
      try { const draft = await invoke<string | null>("draft_take", { key: rel }); if (draft && draft !== disk) { c = draft; recovered = true; } } catch { /* noop */ }
      const path=await invoke<{path:string}>("note_props",{rel}).then(v=>v?.path??rel).catch(()=>rel);
      setContent(c); setActiveRel(rel);setAbsPath(path);setDirty(recovered);
      if (recovered) flash(T("已恢复未保存的草稿"));
    } catch (e) { flash(String(e)); }
  }, [flash]);

  const openFile = useCallback(async () => {
    if (recordingLock.current) { flash("请先停止并保存当前录音"); return; }
    try { const f = await openDialog({ multiple: false, filters: [{ name: "Markdown", extensions: ["md"] }] }); if (f) { setContent(await invoke<string>("note_open", { path: f })); setActiveRel(f); setAbsPath(f); setDirty(false); } } catch (e) { flash(String(e)); }
  }, [flash]);

  const extractSection = (c: string, heading: string): string => {
    return sections(c).find(s=>s.name===heading)?.body??"\n\n";
  };
  const [consent,setConsent]=useState(false);
  const toggleRecord = useCallback(async (confirmed=false) => {
    if(testing)return;
    if (recording.state === "active") { await recording.pause(); return; }
    if (recording.state === "paused") { await recording.resume(); return; }
    if(recording.state==="interrupted")return;
    if(security.locked || security.pending){setSettingsTab("security");setShowSettings(true);return;}
    if (recordingLock.current || recording.state !== "idle" || timeline.loading || timeline.working) return;
    if (!activeRel) { setAskNew(true); flash("请先新建笔记，再开始录音"); return; }
    if (!confirmed) { setConsent(true); return; }
    setConsent(false);
    recordingLock.current = true;
    try {
      await unlock();
      setSaveError("");
      await recording.start(extractSection(contentRef.current,"原文转写"),inputSource,mandarin,activeRel);
    } catch(e) { recordingLock.current=false; flash(String(e)); }
  }, [testing,recording,activeRel,timeline,playback,flash,inputSource,mandarin,locale,security.locked,security.pending]);

  useEffect(()=>{
    if(recording.state==="active") playback.clear();
    if(recording.state==="idle" && !pending && !savingAudio) recordingLock.current=false;
  },[recording.state,pending,savingAudio,playback.clear]);

  const interrupted=recording.state==="interrupted";
  const canStop=recording.state==="active" || recording.state==="paused" || interrupted;
  useEffect(()=>{
    if(!pending && recording.state==="idle" && !savingAudio)return;
    const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue="";};
    window.addEventListener("beforeunload",warn);
    return ()=>window.removeEventListener("beforeunload",warn);
  },[pending,recording.state,savingAudio]);
  const stopRecord = async () => {
    if (!activeRel || savingAudio || (!canStop && !pending)) return;
    setSavingAudio(true);
    setSaveError("");
    try {
      const blocks = pending ?? await recording.stop();
      if(blocks===null){
        setSaveError("");
        if(timeline.data.durationMs)await timeline.load(timeline.data);
        return;
      }
      setPending(blocks);
      const info = await invoke<Timeline>("replay_save",{ path:activeRel, blocks });
      const saved=contentRef.current;
      try {
        await invoke("note_save",{path:activeRel,content:saved});
      } catch(e) {
        const draft=await invoke("draft_save",{key:activeRel,content:saved}).then(()=>true,()=>false);
        throw new Error((draft?"录音已保存，正文已保留为草稿，请重试保存":"录音已保存，正文与草稿写入失败，请勿关闭窗口")+" · "+String(e));
      }
      if(contentRef.current===saved) {
        setDirty(false);
        await invoke("draft_clear",{key:activeRel}).catch(()=>undefined);
      }
      setPending(null);
      setSaveError("");
      await timeline.load(info);
      flash(T("录音已保存"));
    } catch(e) { setSaveError(String(e)); }
    finally {setSavingAudio(false);}
  };
  const exportVoice=async()=>{
    setConfirmExport(false);
    if(security.locked || exporting || !activeRel)return;
    setExporting(true);
    try {
      const path=await saveDialog({defaultPath:(locale==="en"?"Recording-":"录音-")+sourceNames[timeline.source]+".wav",filters:[{name:"WAV",extensions:["wav"]}]});
      if(path){
        await invoke("replay_export_wav",{path,notePath:activeRel,source:timeline.source});
        flash("已导出 WAV");
      }
    }catch(e){flash(String(e));}finally{setExporting(false);}
  };

  const sources=useSources(activeRel?absPath||activeRel:"",questionText(content),locale==="en");
  const generating=useRef(false);
  const reportRequestError=useCallback((error:unknown)=>{
    const detail=error instanceof Error?error.message:String(error);
    if(/^Vault/i.test(detail.trim()) || /^(未配置 CheersAI Vault|写入 Vault 失败)/.test(detail)){
      setSettingsTab("security");
      setShowSettings(true);
      if(locale==="en" && /[一-鿿]/.test(detail)){
        flash(detail.startsWith("Vault 未配置") ? "Vault is not configured. Set up redaction in Security." : "Vault request failed. Check the redaction service and retry.");
      }else flash(detail);
    }else flash(detail);
  },[flash,locale]);

  const onQuestion: QuestionAction = (action,index,question) => {
  if(generating.current||savingAudio||pending){flash(locale==="en"?"Wait for the current operation.":"请等待当前任务结束。");return;}
  const current = contentRef.current;
  const next = applyQuestion(current,action,index,question);
  if (next === current) return;
  if (action === "add" && recording.state !== "idle") {
    if (!recording.insertQuestion(question)) flash(locale==="en"?"Recording is switching. Retry shortly.":"录音状态切换中，请稍后重试");
    else flash(locale==="en"?"Added to transcript":"已加入原文待问清单");
    return; // hook 已同步触发 onTranscript，不能再用 next 覆盖
  }
  if (action === "delete") {
    if (!sources.valid || sources.pending) {
      flash(locale==="en"?"Wait for references to finish loading.":"请等待资料加载或保存完成");
      return;
    }
    const evidence = sources.saved.evidence;
    if (evidence && extractSection(current,"AI推荐提问").trim() === evidence.questions) {
      const remaining = extractSection(next,"AI推荐提问").trim();
      if (remaining !== evidence.questions) sources.record(remaining,evidence.hits);
    }
  }
  contentRef.current = next;
  setContent(next);
  setDirty(true);
  if(action==="add"){setViewMode("verbatim");flash(locale==="en"?"Added to transcript":"已加入原文待问清单");}
};

  type Generation="questions"|"checklist"|"notes"|"summary";
  const [sourceTask,setSourceTask]=useState<Generation>("questions");
  const aiGenerate = useCallback(async (kind:Generation,reviewed?:Hit[])=>{
    const sourceEpoch=sources.epoch.current;
    const revision=sources.revision.current;
    if(generating.current)return;
    setSourceTask(kind);
    if(!sources.valid||sources.pending){
      setCopilot(true);sources.setExpanded(true);return;
    }
    if(sources.hasInput && !reviewed?.length){
      setCopilot(true);sources.setExpanded(true);
      if(!sources.fresh || !sources.preview)void sources.search();
      return;
    }
    if(reviewed?.length && !sources.hasInput)return;
    const live=recording.state==="active"||recording.state==="paused";
    if((!live && recording.state!=="idle") || savingAudio || pending){
      flash(locale==="en"?"Finish saving the recording before generating.":"请先停止并保存当前录音");return;
    }
    const requestedDoc=docRef.current;
    const original=live?writeSection(contentRef.current,"原文转写",recording.confirmed.current):contentRef.current;
    if(live&&!recording.confirmed.current.trim()){
      flash(locale==="en"?"Wait for the first complete sentence.":"请等待首句转写完成。");return;
    }
    const en=locale==="en";
    generating.current=true;
    setBusy(kind);
    try {
      await unlock();
      const pre=await invoke<{mode?:string;model_configured:boolean;message:string}>("ai_precheck");
      if(!pre.model_configured){
        setSettingsTab("ai");setShowSettings(true);flash(pre.message);return;
      }
      if(pre.mode==="online"){
        const status=await invoke<{ready:boolean}>("privacy_status").catch(()=>null);
        if(!status?.ready){
          setSettingsTab("security");setShowSettings(true);
          flash(en?"Connect Vault in Security before generating. No text sent.":"请先安装或连接 Vault 并检测服务。未发送原文。");return;
        }
      }
      if(docRef.current!==requestedDoc || ((sources.epoch.current!==sourceEpoch || sources.revision.current!==revision)))return;
      const cmd={notes:"ai_generate_notes",questions:"ai_generate_questions",checklist:"ai_generate_checklist",summary:"ai_generate_summary"}[kind];
      const r=await invoke<{section:string;content:string;count:number;engine:string}>(cmd,{
        content:"## 原文转写\n"+questionText(original),...(reviewed?.length?{references:reviewed.map(h=>h.text)}:{})
      });
      if((sources.epoch.current!==sourceEpoch || sources.revision.current!==revision))return;
      if(docRef.current!==requestedDoc)return;
      if(!r?.content?.trim() || !r.count){flash(en?"No grounded result. Previous content kept.":"没有可核对的结果，已保留原内容。");return;}
      if(!questionText(contentRef.current).startsWith(questionText(original)) || extractSection(original,r.section)!==extractSection(contentRef.current,r.section)){
        flash(en?"Transcript changed. Generate again.":"原文已变化，请重新生成。");return;
      }
      if(pre.mode==="online" && r.engine!=="online"){
        flash(en?"Online response unusable. Previous result kept.":"未获得有效在线结果，已保留原内容。");
        setCopilot(true);return;
      }
      contentRef.current=writeSection(contentRef.current,r.section,r.content);
      setContent(contentRef.current);
      if(kind==="questions"){sources.record(r.content.trim(),reviewed??[]);setCopilot(true);}
      if(kind!=="questions"){
        setViewMode("notes");
        if(reviewed?.length){if(sources.dirty)void sources.save();sources.setExpanded(false);}
        requestAnimationFrame(()=>document.querySelector<HTMLElement>(kind==="checklist"?".reading-addendum":kind==="notes"?"[data-note-generated]":"[data-note-summary]")?.scrollIntoView({block:"start"}));
      }
      setDirty(true);
      const engine=r.engine==="online"?(en?"Redacted online":"在线模型 · 已脱敏"):
        (en?"Local rules":"本地规则");
      flash((kind==="checklist"?(en?"Highlights & actions":"要点与行动"):T(r.section))+" · "+r.count+" · "+engine);
    }catch(e){reportRequestError(e);}finally{generating.current=false;setBusy("");}
  }, [flash,reportRequestError,locale,recording.state,recording.confirmed,savingAudio,pending,sources]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && ["INPUT", "TEXTAREA"].includes(t.tagName)) return;
      if (!(e.metaKey || e.ctrlKey)) return;
      const k = e.key.toLowerCase();
      if (k === "n") { e.preventDefault(); setAskNew(true); }
      else if (k === "s") { e.preventDefault(); void save(); }
      else if (k === "k") { e.preventDefault(); setShowPalette((v) => !v); }
      else if (k === "r") { e.preventDefault(); void toggleRecord(); }
      else if (k === "o") { e.preventDefault(); void openFile(); }
    };
    window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey);
  }, [save, toggleRecord, openFile]);

  // Continuous ASR can indefinitely postpone an edit debounce.
  useEffect(()=>{
    if(!activeRel||recording.state!=="active")return;
    const id=setInterval(()=>{void invoke("draft_save",{key:activeRel,content:contentRef.current})
      .catch(()=>setSaveError("录音草稿保存失败，请检查磁盘空间"));},10000);
    return ()=>clearInterval(id);
  },[activeRel,recording.state]);
  // 自动保存草稿（防抖 800ms），异常关闭后可恢复。
  useEffect(() => {
    if (!activeRel || !dirty) return;
    const t = setTimeout(() => { void invoke("draft_save", { key: activeRel, content: contentRef.current }).catch(() => undefined); }, 800);
    return () => clearTimeout(t);
  }, [content, activeRel, dirty]);

  const exportAs = useCallback(async (kind: "html" | "word" | "pdf") => {
    if (!activeRel) { flash(T("请先打开一篇笔记")); return; }
    try {
      const html = marked.parse(contentRef.current, { async: false }) as string;
      const title = activeRel.split("/").slice(-1)[0].replace(/\.md$/, "");
      const ext = kind === "html" ? "html" : kind === "word" ? "doc" : "pdf";
      const path = await saveDialog({ defaultPath: `${title}.${ext}`, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
      if (!path) return;
      const cmd = kind === "html" ? "export_html" : kind === "word" ? "export_word" : "export_pdf";
      await invoke(cmd, { title, html, path });
      flash(`${T("导出")} ${ext.toUpperCase()}`);
    } catch (e) { flash(String(e)); }
  }, [activeRel, flash]);

  const changeTheme = useCallback((patch: Partial<Theme>) => {
    setTheme((prev) => { if (!prev) return prev; const next = { ...prev, ...patch }; applyTheme(next); void saveTheme(next as ThemeConfig); return next; });
  }, []);

  const sidebarMax=Math.max(200,Math.min(440,Math.floor(viewport-460-(copilot?Math.min(300,viewport*.27):0))));
  const effectiveWidth=Math.min(sidebarWidth,sidebarMax);
  function startResize(e: React.MouseEvent) {
    e.preventDefault();
    const startX = e.clientX; const startW = effectiveWidth;
    const move = (ev: MouseEvent) => {
      const w = startW + ev.clientX - startX;
      if (w < 120) { setSidebarOpen(false); return; } // 拖到最小自动关闭
      setSidebarWidth(Math.max(200, Math.min(sidebarMax, w)));
    };
    const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); document.body.style.cursor = ""; };
    window.addEventListener("mousemove", move); window.addEventListener("mouseup", up); document.body.style.cursor = "col-resize";
  }

  if (!theme) return <div className="boot">{T("载入中…")}</div>;
  if (splash) return (
    <div className="splash">
      <img className="splash-logo" src={logoUrl} alt="CheersAI" />
      <h1 className="splash-title">CheersAI Note</h1>
      <p className="splash-slogan">{T("不止安心地记录，更能智慧地提问。")}</p>
    </div>
  );
  const bs = theme.buttonStyle;


  const menus: Record<string, { label: string; run: () => void }[]> = {
    文件: [
      { label: `${T("新建笔记")}  ⌘N`, run: () => setAskNew(true) },
      { label: `${T("打开文件")}  ⌘O`, run: () => void openFile() },
      { label: `${T("保存")}  ⌘S`, run: () => void save() },
      { label: T("导出 PDF…"), run: () => void exportAs("pdf") },
      { label: T("导出 Word…"), run: () => void exportAs("word") },
      { label: T("导出 HTML…"), run: () => void exportAs("html") },
      { label: T("在 Obsidian 中打开"), run: () => void (activeRel?invoke<string|null>("note_open_obsidian",{rel:activeRel}).then(folder=>{if(folder)flash((locale==="en"?"Open as an Obsidian vault: ":"请在 Obsidian 中将此目录作为仓库打开：")+folder)}):invoke<string>("obsidian_open",{vault:null,file:null})).catch(e=>flash(String(e))) },
    ],
    编辑: [{ label: T("撤销"), run: () => document.execCommand("undo") }, { label: T("重做"), run: () => document.execCommand("redo") }],
    视图: [
      { label: locale==="en"?"Checklist notes":"清单体笔记", run: () => setViewMode("notes") },
      { label: locale==="en"?"Transcript":"逐字原文", run: () => setViewMode("verbatim") },
      { label: T("源码"), run: () => setViewMode("source") },
      { label: T("分栏"), run: () => setViewMode("split") },
      { label: T("预览"), run: () => setViewMode("preview") },
      { label: sidebarOpen ? T("关闭文件树") : T("显示文件树"), run: () => setSidebarOpen((v) => !v) },
      { label: `${T("命令面板")}  ⌘K`, run: () => setShowPalette(true) },
    ],
    插入: [
      { label: locale==="en"?"Checklist":"清单", run: () => void aiGenerate("checklist") },
      { label: locale==="en"?"Generate notes":"笔记", run:()=>void aiGenerate("notes") },
      { label: T("AI推荐提问"), run: () => void aiGenerate("questions") },
      { label: T("全文内容摘要"), run: () => void aiGenerate("summary") },
    ],
    格式: [
      ...[["加粗","**"],["斜体","*"],["行内代码","`"]].map(([label,marker])=>({
        label:T(label),run:()=>{ setViewMode(v=>v==="source"?v:"split"); window.dispatchEvent(new CustomEvent("note-format",{detail:marker})); }
      })),
    ],
    工具: [
      { label: recording.state === "active" ? T("暂停录音") : recording.state === "paused" ? T("继续录音") : T("开始录音"), run: () => void toggleRecord() },
      { label: T("停止录音"), run: () => void stopRecord() },
      { label: T("设置"), run: () => setShowSettings(true) },
    ],
    帮助: [{ label: locale==="en" ? "Help & feedback" : "帮助与反馈", run: () => setShowFeedback(true) }, { label: T("关于 CheersAI Note"), run: () => setShowAbout(true) }, { label: T("隐私协议"), run: () => setShowPrivacy(true) }],
  };

  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

  return (
    <I18nContext.Provider value={i18n}>
    <div className="app-shell">
      <header className="titlebar">
        <div className="brand-mini" title="CheersAI Note"><img src={logoUrl} alt="CheersAI Note" width="29" height="29" onError={e=>{e.currentTarget.hidden=true}}/><span>CheersAI Note</span></div>
        <span className="topbar-slogan"><span>{T("不止安心地记录")}</span><span>{T("更能智慧地提问")}</span></span>
        <nav className="menubar" aria-label={locale==="en"?"Main menu":"主菜单"} onKeyDown={e=>{if(e.key==="Escape"){e.currentTarget.querySelector<HTMLElement>('[aria-expanded=true]')?.focus();setMenuOpen(null);}}} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setMenuOpen(null);}} onMouseLeave={() => setMenuOpen(null)}>
          {Object.keys(menus).map((name) => {
            const nameKey: Record<string,string> = {"文件":"file","编辑":"edit","视图":"view","插入":"insert","格式":"format","工具":"tools","帮助":"help"};
            return (
            <div key={name} className="menu-item">
              <button className="menu-label" aria-expanded={menuOpen===name} onClick={() => setMenuOpen(menuOpen === name ? null : name)}>{i18n.t(nameKey[name])}</button>
              {menuOpen === name && <div className="menu-dropdown">{menus[name].map((it) => <button key={it.label} onClick={() => { setMenuOpen(null); it.run(); }}>{it.label}</button>)}</div>}
            </div>
            );
          })}
        </nav>
        <div className="titlebar-actions">
          <Notices en={locale==="en"} errors={[saveError,recording.error,timeline.error,playback.error].filter(Boolean).map(e=>message(e,locale))}
            warnings={[...recording.quality,...(recording.autoPaused&&recording.state==="paused"?[locale==="en"?"Recording paused. Resume manually.":"已达到连续录音时长，点击继续录音。"]:[])].map(e=>message(e,locale))}
            toast={toast?message(T(toast),locale):""} go={dest=>{
              if(dest==="sound"){document.querySelector<HTMLButtonElement>(".rc-source>button")?.click();return;}
              setSettingsTab(dest as SettingsTab);setShowSettings(true);
            }}/>
          <button className="icon-btn" title={T("命令面板")} onClick={() => setShowPalette(true)}><Command aria-hidden="true"/>K</button></div>
      </header>

      {/* 播放条（Pear Note 风格）：录音状态 + 停止 + 拖动播放 */}
      <div className="playbar" role="group" aria-label={locale==="en"?"Audio":"音频控制"}>
        {security.locked&&<button data-unlock onClick={()=>{setSettingsTab("security");setShowSettings(true);}}><LockKeyhole aria-hidden="true"/>{locale==="en"?"Recordings locked":"录音已锁定"}</button>}
        <Pop style="rc-source" label={locale==="en"?"Recording input":"录音来源"} icon={<><Mic size={15}/>{inputSource==="mix"?(locale==="en"?"Both":"双路录音"):sourceNames[inputSource]} ▾</>}>
          <strong>{locale==="en"?"Record from":"录音来源"}</strong>
          {(["mic","system","mix"] as const).map((src,i)=><button key={src} disabled={testing||recording.state!=="idle"||savingAudio}
            aria-pressed={inputSource===src} onClick={()=>setInputSource(src)}>
            {(locale==="en"?["In person · Mic","Playback · System","Call · System + Mic"]:["现场交流 · 麦克风","播放课程 · 系统声","线上会议 · 系统声 + 麦克风"])[i]}</button>)}
          <InputCheck key={inputSource} source={inputSource} en={locale==="en"} busy={recording.state!=="idle"||savingAudio} testing={testing} setTesting={setTesting}/>
        </Pop>
        <button disabled={testing || interrupted || security.pending || savingAudio || !!pending || timeline.loading || timeline.working || (recording.state!=="idle" && !canStop)} className={"playbar-rec" + (recording.state === "active" || recording.state === "paused" ? " active" : "")} onClick={() => void toggleRecord()} title={recording.state === "active" ? T("暂停") : recording.state === "paused" ? T("继续") : T("录音")}>
          {recording.state==="active"?<Pause/>:recording.state==="paused"?<Play/>:<Mic/>}
        </button>
        <button className="icon-btn" disabled={savingAudio || (!canStop && !pending)} onClick={() => void stopRecord()} title={T("停止录音")}>{(pending || interrupted) && !savingAudio ? T("重试保存") : <Square fill="currentColor"/>}</button>
        <span className="playbar-time">{mmss(recording.state !== "idle" ? recording.seconds : playback.position)} / {playback.duration ? mmss(playback.duration) : mmss(recording.seconds)}</span>
        <button className="icon-btn" onClick={() => playback.toggle()} disabled={!playback.duration} title={playback.playing ? T("暂停播放") : T("播放")}>{playback.playing?<Pause/>:<Play fill="currentColor"/>}</button>
        <input disabled={!playback.duration} aria-label={locale==="en"?"Playback position":"回听进度"} className="playbar-seek" type="range" min={0} max={Math.max(playback.duration, 0.1)} step={0.1}
          value={recording.state !== "idle" ? recording.seconds : playback.position}
          onChange={(e) => playback.seek(Number(e.target.value))} />
        <label className="playbar-speed">{T("速度")}
          <select aria-label={T("速度")} defaultValue={1} onChange={(e) => playback.setRate(Number(e.target.value))}>
            {[0.75, 1, 1.25, 1.5, 2].map((v) => <option key={v} value={v}>{v}×</option>)}
          </select>
        </label>
        {recording.limit>0 && (recording.state==="active"||recording.state==="paused") && <span className="rc-pause">{recording.autoPaused?(locale==="en"?"Paused · press play to resume":"已暂停 · 点击继续"):(locale==="en"?"Session limit ":"单次上限 ")+mmss(recording.limit)}</span>}
        {!!timeline.data.durationMs && recording.state==="idle" && <Pop label={locale==="en"?"Audio tools":"音频工具"} icon={<><AudioLines/>{locale==="en"?"Audio tools":"音频工具"} ▾</>}>
          <strong>{locale==="en"?"Playback & export track":"回听与导出音轨"}</strong>
          {timeline.data.tracks.map(t=><button key={t.source} disabled={timeline.working} aria-pressed={timeline.source===t.source} onClick={()=>void timeline.load(timeline.data,t.source)}>{sourceNames[t.source]}</button>)}
          <hr/>
          <button data-end onClick={()=>timeline.setExpanded(!timeline.expanded)} aria-expanded={timeline.expanded}><AudioLines aria-hidden="true"/>{T("分段")}</button>
          <button data-end disabled={timeline.working || playback.position<=0 || playback.position>=playback.duration} onClick={()=>void timeline.changeCuts([...timeline.data.cuts,Math.round(playback.position*1000)])}><Scissors aria-hidden="true"/>{T("在此切分")}</button>
          <button data-end disabled={timeline.working} onClick={()=>void timeline.identify()}><Users aria-hidden="true"/>{timeline.working?T("处理中…"):locale==="en"?"Identify speakers":"区分发言"}</button>
          <button data-end disabled={exporting||security.pending} onClick={()=>setConfirmExport(true)} title={T("导出当前音轨为未加密的 WAV 文件")}><Download aria-hidden="true"/>{locale==="en"?"Export WAV":"导出音频"}</button>
        </Pop>}
        {(savingAudio || timeline.loading) && <span>{T(savingAudio?"保存中…":"加载中…")}</span>}
      </div>
      {!!playback.duration && <AudioPane expanded={timeline.expanded} toggle={()=>timeline.setExpanded(!timeline.expanded)} en={locale==="en"}>
        <Regions timeline={timeline.data} source={timeline.source} play={playback.playFrom} turns={timeline.turns} changeCuts={timeline.changeCuts}/>
      </AudioPane>}

      <ToolStrip label={locale==="en"?"Note tools":"笔记工具"}>
        <button title={sidebarOpen?T("关闭文件树"):T("显示文件树")} aria-expanded={sidebarOpen} onClick={()=>setSidebarOpen(!sidebarOpen)}><PanelLeft/></button>
        <Tool icon={FilePlus2} style={bs} label={i18n.t("newNote")} run={()=>setAskNew(true)}/>
        <Tool icon={FolderOpen} style={bs} label={i18n.t("open")} run={()=>void openFile()}/>
        <Tool icon={Save} style={bs} label={i18n.t("save")} dirty={dirty} run={()=>void save()}/>
        <span className="toolbar-sep" />
        <Tool icon={MessagesSquare} style={bs} label={i18n.t("ask")} disabled={!!busy} run={()=>void aiGenerate("questions")}/>
        <Tool icon={ListChecks} style={bs} label={locale==="en"?"Checklist":"清单"} disabled={!!busy} run={()=>void aiGenerate("checklist")}
          tip={locale==="en"?"Extract highlights without changing the transcript":"提炼要点与行动，保留原话"}/>
        <Tool icon={NotebookPen} style={bs} label={locale==="en"?"Generate notes":"笔记"} tip={locale==="en"?"Generate structured notes":"按所选技能生成主题笔记"} disabled={!!busy} run={()=>void aiGenerate("notes")}/>
        <Tool icon={AlignLeft} style={bs} label={i18n.t("summary")} disabled={!!busy} run={()=>void aiGenerate("summary")}/>
        <span className="toolbar-spacer" />
        <button onClick={()=>setCopilot(!copilot)} aria-expanded={copilot}><PanelRight aria-hidden="true"/>{locale==="en"?"Copilot":"副驾"}</button>
        <div className="view-toggle">
          <button aria-pressed={viewMode==="notes"} className={viewMode==="notes"?"active":""} onClick={()=>setViewMode("notes")}>{locale==="en"?"Notes":"清单体"}</button>
          <button aria-pressed={viewMode==="verbatim"} className={viewMode==="verbatim"?"active":""} onClick={()=>setViewMode("verbatim")}>{locale==="en"?"Transcript":"逐字原文"}</button>
          <button aria-pressed={viewMode==="source"} className={viewMode === "source" ? "active" : ""} onClick={() => setViewMode("source")}>{i18n.t("source")}</button>
          <button aria-pressed={viewMode==="split"} className={viewMode === "split" ? "active" : ""} onClick={() => setViewMode("split")}>{i18n.t("split")}</button>
          <button aria-pressed={viewMode==="preview"} className={viewMode === "preview" ? "active" : ""} onClick={() => setViewMode("preview")}>{i18n.t("preview")}</button>
        </div>
      </ToolStrip>

      <main className="main">
        {sidebarOpen && (
          <aside className="sidebar" id="note-library" style={{width:effectiveWidth}}>
            <FirstSteps en={locale==="en"} signedIn={loginState.kind==="authenticated"} revision={storageRevision}
              files={()=>{setSettingsTab("files");setShowSettings(true);}}
              plugins={()=>{setSettingsTab("plugins");setShowSettings(true);}}
              login={()=>setShowLogin(true)}/>
            <FileTree
              dirty={dirty}
              archiveBusy={security.pending||timeline.working||timeline.loading||exporting||playback.playing}
              blocked={recording.state!=="idle"?(locale==="en"?"Stop recording first.":"请先停止录音。"):
                pending||savingAudio?(locale==="en"?"Finish saving the recording first.":"请先完成录音保存。"):
                sources.dirty?(locale==="en"?"Save question references first.":"请先保存副驾中的提问资料。"):
                busy||sources.pending?(locale==="en"?"Wait for the current task to finish.":"请等待当前任务完成。"):undefined}
              onPathChange={(from,to)=>{
                if(!activeRel || (activeRel!==from && !activeRel.startsWith(from+"/")))return;
                if(to===null){
                  setActiveRel(null);setAbsPath("");setDirty(false);setContent(MEETING_TEMPLATE);
                  setSaveError("");return;
                }
                const rel=to+activeRel.slice(from.length);
                setActiveRel(rel);
                setAbsPath(absPath.endsWith(activeRel)?absPath.slice(0,-activeRel.length)+rel:rel);
                void invoke<{path:string}>("note_props",{rel}).then(p=>{if(docRef.current===rel&&p?.path)setAbsPath(p.path);}).catch(()=>undefined);
              }}
              tree={tree} activeRel={activeRel}
              onOpen={(rel) => void openNote(rel)} onChanged={() => void refresh()} flash={flash}
              onClose={() => setSidebarOpen(false)}
              onSettings={() => setShowSettings(true)}
              onLogin={()=>setShowLogin(true)}
              loggedIn={loginState.kind === "authenticated"} accountName={loginState.display_name??undefined}
            />
            <div className="sidebar-resizer" role="separator" tabIndex={0} aria-orientation="vertical"
              aria-label={locale==="en"?"Library width":"文件栏宽度"} aria-controls="note-library" aria-valuemin={200} aria-valuemax={sidebarMax} aria-valuenow={effectiveWidth}
              onMouseDown={startResize} onKeyDown={e=>{
                const sizes:Record<string,number>={ArrowLeft:effectiveWidth-16,ArrowRight:effectiveWidth+16,Home:200,End:sidebarMax};
                if(e.key==="Enter")setSidebarOpen(false);
                else if(Object.hasOwn(sizes,e.key))setSidebarWidth(Math.min(sidebarMax,Math.max(200,sizes[e.key])));
                else return;
                e.preventDefault();
              }}/>
          </aside>
        )}
        <section className="editor-pane">
          <Editor recording={recording.state!=="idle"} onThemeChange={changeTheme} position={playback.playing?Math.floor(playback.position*10)*100:-1} en={locale==="en"} docId={activeRel ?? "new"} content={content} theme={theme} mode={viewMode} onChange={(v) => { contentRef.current=v; setContent(v); setDirty(true); }} lines={!security.locked && playback.duration ? timeline.data.blocks : undefined} onSeek={timeline.locate} />
        </section>
        {copilot && <Copilot onQuestion={onQuestion} key={activeRel} content={content}
          evidence={sources.valid?sources.saved.evidence:undefined}
          picker={<SourcePicker state={sources} busy={!!busy} task={sourceTask} ask={()=>void aiGenerate(sourceTask,sources.chosen)}
            settings={()=>{setSettingsTab("ai");setShowSettings(true);}}/>} en={locale==="en"} locate={index=>{
          if(viewMode==="source"||viewMode==="split")setViewMode("notes");
          requestAnimationFrame(()=>{
            const row=document.querySelector<HTMLElement>(`.reading [data-utterance="${index}"]`);
            if(!row){
              const line=questionText(content).split("\n")[index];
              if(line)window.dispatchEvent(new CustomEvent("locate-note-text",{detail:line}));
              setViewMode("source");
              return;
            }
            row.focus({preventScroll:true});
            row.scrollIntoView({block:"center"});
          });
        }}/>}
      </main>

      <footer className="statusbar">
        <AiLedger en={locale==="en"}/>
        <button className="privacy-badge" title={T("有权限的应用可读取或同步明文内容。录音与回听索引加密，导出 WAV 为明文。")} onClick={() => setShowPrivacy(true)}><ShieldCheck aria-hidden="true"/>{i18n.t("localPrivacy")}</button>
        <button className="version-link" title={locale==="en"?"Version and updates":"版本与更新"} onClick={()=>{setSettingsTab("about");setShowSettings(true);}}>v{config.version}{updates.available?" ↑":""}</button>
        <span className="status-spacer" />
        {activeRel && <span className="status-path" title={absPath}>{absPath || activeRel}</span>}
        {activeRel && absPath && <button className="icon-btn" title={T("复制绝对路径")} onClick={() => { void navigator.clipboard.writeText(absPath); flash("已复制绝对路径"); }}><Copy/></button>}
        {!activeRel && <span>{i18n.t("unsavedNote")}</span>}
        <span>{content.length} {i18n.t("words")}</span>
        <span>{dirty ? i18n.t("notSaved") : i18n.t("saved")}</span>
      </footer>

      {consent && <div className="modal"><div role="dialog" className="modal-box">
        <h2>{locale==="en"?"Recording consent":"录音确认"} · {sourceNames[inputSource]}</h2>
        <label>{locale==="en"?"Speech recognition":"语音识别"}<select value={mandarin?"zh":"auto"} onChange={e=>setMandarin(e.target.value==="zh")}>
          <option value="auto">{locale==="en"?"Auto · multilingual":"自动 · 多语言"}</option>
          <option value="zh">{locale==="en"?"Mandarin · experimental":"普通话优先 · 试用"}</option>
        </select></label>
        <p>{locale==="en"?"Confirm participant consent. Notes and drafts are plaintext and may be synced by other apps.":"请确认已取得参与者的录音同意。正文和草稿为明文，有权限的应用可读取或同步。录音和索引加密保存。"}</p>
        <button onClick={()=>setConsent(false)}>{T("取消")}</button>
        <button data-confirm-recording onClick={()=>void toggleRecord(true)}>{locale==="en"?"Confirm and record":"已取得同意，开始录音"}</button>
      </div></div>}
      {askNew && <Prompt title={T("新建笔记")} initial={T("新笔记")} onOk={(t) => void createNote(t)} onCancel={() => setAskNew(false)} />}

      {showPalette && <CommandPalette close={()=>setShowPalette(false)} items={[
        ...(["questions","checklist","notes","summary"] as const).map((kind,i)=>({id:"generate "+kind,label:(locale==="en"?["Ask","Checklist","Generate notes","Summary"]:["智能提问","清单","笔记","全文摘要"])[i],run:()=>void aiGenerate(kind)})),
        {id:"new note",label:"新建笔记",shortcut:"⌘N",run:()=>setAskNew(true)},
        {id:"open file",label:"打开文件",shortcut:"⌘O",run:()=>void openFile()},
        {id:"save",label:"保存",shortcut:"⌘S",run:()=>void save()},
        {id:"record pause resume",label:"录音/暂停",shortcut:"⌘R",run:()=>void toggleRecord()},
        {id:"settings",label:"设置",run:()=>setShowSettings(true)},
        {id:"about",label:"关于",run:()=>setShowAbout(true)},
        {id:"privacy",label:"隐私协议",run:()=>setShowPrivacy(true)},
        {id:"recording security vault redaction 录音安全 脱敏 敏感词",label:locale==="en"?"Security":"安全管理",run:()=>{setSettingsTab("security");setShowSettings(true);}},
      ]}/>}
      {confirmExport && <div className="modal" onClick={()=>setConfirmExport(false)}>
        <div className="modal-box" role="alertdialog" aria-labelledby="wav-warning" onClick={e=>e.stopPropagation()}>
          <h2 id="wav-warning">{locale==="en"?"Export unencrypted audio?":"导出未加密录音？"}</h2>
          <p>{locale==="en"?"Anyone with access to the WAV can play it. The encrypted original stays intact.":"有文件权限的人均可播放 WAV 副本。原始加密录音保持不变。"}</p>
          <div className="prompt-actions"><button autoFocus onClick={()=>setConfirmExport(false)}>{T("取消")}</button>
            <button className="primary" onClick={()=>void exportVoice()}>{locale==="en"?"Save WAV copy":"保存 WAV 副本"}</button></div>
        </div>
      </div>}
      <SettingsModal storageChanged={reset=>{
        setStorageRevision(v=>v+1);
        if(reset){setActiveRel(null);setAbsPath("");setDirty(false);setContent(MEETING_TEMPLATE);contentRef.current=MEETING_TEMPLATE;void refresh();}
      }} account={loginState} onManage={()=>{setShowSettings(false);setShowLogin(true);}} updates={updates} dirty={dirty||sources.dirty||!!busy} sources={sources} security={security} blocked={recording.state!=="idle"||!!pending||savingAudio||timeline.loading||timeline.working||exporting} open={showSettings} onClose={() => setShowSettings(false)} theme={theme} changeTheme={changeTheme} flash={flash} viewMode={viewMode} setViewMode={setViewMode} initialTab={settingsTab} locale={locale} changeLocale={changeLocale} />

      {showFeedback && <FeedbackDialog en={locale==="en"} close={() => setShowFeedback(false)} />}
      {showAbout && (
        <div className="modal" onClick={() => setShowAbout(false)}>
          <div className="modal-box about-box" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head"><h2>{T("关于")}</h2><button className="icon-btn" onClick={() => setShowAbout(false)} aria-label={locale==="en"?"Close":"关闭"}><X/></button></div>
            <About />
            <FeedbackButton en={locale==="en"} />
            <div className="modal-subhead"><h3>{T("隐私政策")}</h3></div>
            <div className="privacy-summary">{(locale==="en"?PRIVACY_SUMMARY_EN:PRIVACY_SUMMARY).map((r) => <div key={r.item}><strong>{r.item}</strong>{locale==="en"?": ":"："}{r.collected} — {r.detail}</div>)}</div>
            <PolicyPreview text={locale==="en"?PRIVACY_FULL_EN:PRIVACY_FULL}/>
          </div>
        </div>
      )}

      {showLogin && <LoginPanel en={locale==="en"} onState={setLoginState} onClose={()=>setShowLogin(false)}/>}

      {showPrivacy && (
        <div className="modal" onClick={() => setShowPrivacy(false)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head"><h2>{T("隐私政策")}</h2><button className="icon-btn" onClick={() => setShowPrivacy(false)} aria-label={locale==="en"?"Close":"关闭"}><X/></button></div>
            <div className="privacy-summary">{(locale==="en"?PRIVACY_SUMMARY_EN:PRIVACY_SUMMARY).map((r) => <div key={r.item}><strong>{r.item}</strong>{locale==="en"?": ":"："}{r.collected} — {r.detail}</div>)}</div>
            <PolicyPreview text={locale==="en"?PRIVACY_FULL_EN:PRIVACY_FULL}/>
          </div>
        </div>
      )}

    </div>
    </I18nContext.Provider>
  );
}



function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" className={"toggle" + (on ? " on" : "")} role="switch" aria-checked={on} onClick={() => onChange(!on)}>
      <span className="toggle-knob" />
    </button>
  );
}

function FontPicker({ label, value, fonts, onChange }: { label: string; value: string; fonts: string[]; onChange: (v: string) => void }) {
  // 当前字体值可能带引号/回退，提取首个族名用于下拉回显。
  const current = value.split(",")[0].replace(/["']/g, "").trim();
  const list = fonts.length ? fonts : [current || "PingFang SC"];
  return (
    <label>{label}
      <select value={current} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value)}>
        {!list.includes(current) && current && <option value={current}>{current}</option>}
        {list.map((f) => <option key={f} value={f}>{f}</option>)}
      </select>
    </label>
  );
}

type SettingsTab="security" | "about" | "appearance" | "editor" | "files" | "hotkeys" | "plugins" | "skills" | "ai";
function SettingsModal({ storageChanged,account,onManage,updates,dirty,sources,security,blocked,open, onClose, theme, changeTheme, flash, viewMode, setViewMode, initialTab, locale, changeLocale }: SecurityProps & {
  account:Account;onManage:()=>void;updates:Updates;dirty:boolean;
  storageChanged:(reset:boolean)=>void;
  sources:ReturnType<typeof useSources>;
  open: boolean; onClose: () => void; theme: Theme; changeTheme: (p: Partial<Theme>) => void; flash: (m: string) => void; viewMode: ViewMode; setViewMode: (m: ViewMode) => void; initialTab?: SettingsTab; locale: Locale; changeLocale: (l: Locale) => void;
}) {
  const [selectedTab,setTab]=useState<SettingsTab>();
  const tab=selectedTab??initialTab??"appearance";
  useEffect(()=>{if(!open)setTab(undefined);},[open]);
  const [components, setComponents] = useState<{ id: string; label: string; installed: boolean; reason: string | null }[]>([]);
  const [result,setResult]=useState("");
  const [problem,setProblem]=useState("");
  const [checking,setChecking]=useState(false);
  const en=locale==="en";
  async function runCheck(change?: "vault"|"audio"|"local", value?:string) {
    setProblem("");setResult("");setChecking(true);
    try {
      if(change==="local"){
        setComponents(await invoke<typeof components>("component_set_local_root",{dir:value??localRoot}));
        setResult(en?"Resource preference saved. Check each component below.":"资源路径已保存，请核对各组件状态。");
        return;
      }
      if(change==="vault") {
        if(dirty||blocked) throw Error(en?"Save your work and stop recording first.":"请先保存修改并结束录音或当前任务。");
        setVault(await invoke<string>("vault_set",{dir:value??vault}));
        storageChanged(true);
      }
      if(change==="audio") await invoke("audio_dir_set",{dir:value??audio});
      const [notes,clips]=await invoke<string[]>("check_storage");
      storageChanged(false);
      setResult((en?"Saved folders passed read/write checks":"当前生效目录读写正常")+"\n"+notes+"\n"+clips);
    } catch(e){setProblem(String(e));}
    finally{setChecking(false);}
  }
  useEffect(()=>{setResult("");setProblem("");},[open,tab]);
  const [localRoot, setLocalRoot] = useState("");
  const [vault, setVault] = useState("");
  const [audio, setAudio] = useState("");
  const [fonts, setFonts] = useState<string[]>([]);

  const [pos, setPos] = useState({ x: 0, y: 0 });
  const i18n = useI18n();
  const T = (zh: string) => i18n.tr(zh);
  const reasonText = (r: string) => {
    if (locale !== "en") return r;
    return r
      .replace(/请在设置页指定本地资源或下载安装/g, "specify local assets or install it in Settings")
      .replace(/未安装/g, "Not installed")
      .replace(/组件/g, "Component");
  };
  const settingsI18n = (label: string) => {
    const map: Record<string,string> = { "关于":"about","外观":"appearance","编辑器":"editorTab","文件与链接":"filesLinks","快捷键":"hotkeys","核心插件":"corePlugins","技能":"skills","AI 与模型":"aiModel" };
    if(label==="安全管理")return locale==="en"?"Security":label;
    return i18n.t(map[label] ?? label);
  };

  useEffect(() => {
    if (!open) return;
    if (tab === "plugins" || tab === "files") {
      void invoke<typeof components>("component_list").then(setComponents).catch(() => undefined);
      void invoke<string | null>("component_local_root").then((v) => setLocalRoot(v ?? "")).catch(() => undefined);
      void invoke<string>("vault_path").then(setVault).catch(e => setProblem(String(e)));
      void invoke<string | null>("audio_dir_get").then((v) => setAudio(v ?? "")).catch(e => setProblem(String(e)));
    }
    if (tab === "appearance") { void invoke<string[]>("list_fonts").then(v=>setFonts(v??[])).catch(() => setFonts([])); }

  }, [open, tab]);

  if (!open) return null;
  const tabs: [SettingsTab, string][] = [["about", "关于"], ["appearance", "外观"], ["editor", "编辑器"], ["files", "文件与链接"], ["security","安全管理"], ["hotkeys", "快捷键"], ["plugins", "核心插件"], ["skills", "技能"], ["ai", "AI 与模型"]];

  async function pick(target: "local" | "vault" | "audio") {
    const p = await openDialog({ directory: true, multiple: false }); if (!p) return;
    if (target === "local") setLocalRoot(p); else if (target === "vault") setVault(p); else setAudio(p);
    await runCheck(target,p);
  }
  function startDrag(e: React.MouseEvent) {
    e.preventDefault();
    const sx = e.clientX - pos.x, sy = e.clientY - pos.y;
    const move = (ev: MouseEvent) => setPos({ x: ev.clientX - sx, y: ev.clientY - sy });
    const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); };
    window.addEventListener("mousemove", move); window.addEventListener("mouseup", up);
  }
  return (
    <div className="settings-overlay" onClick={onClose}>
      <div className="settings" style={{ transform: `translate(${pos.x}px, ${pos.y}px)` }} onClick={(e) => e.stopPropagation()}>
        <aside className="settings-nav">
          <div className="settings-title">{T("设置")}</div>
          {tabs.map(([id, label]) => {const Icon=settingIcons[id];return <button aria-current={tab===id?"page":undefined} key={id} className={tab === id ? "active" : ""} onClick={() => setTab(id)}><Icon aria-hidden="true"/>{settingsI18n(label)}</button>})}
        </aside>
        <section className="settings-content" key={tab}>
          <div className="settings-head" onMouseDown={startDrag}><h2>{settingsI18n(tabs.find(([id]) => id === tab)?.[1] ?? "")}</h2><button className="icon-btn" onMouseDown={(e)=>e.stopPropagation()} onClick={onClose} aria-label={locale==="en"?"Close":"关闭"}><X/></button></div>
          {(tab==="files"||tab==="plugins") && <div className="setup-hint" role="status">
            {checking?(en?"Checking…":"检查中…"):problem?<span className="setup-error">{problem}</span>:result}
          </div>}
          {tab==="security" && <RecordingSecurity security={security} blocked={blocked} en={locale==="en"}/>}
          {tab === "about" && (
            <div className="settings-group about-settings">
              <About />
              <UpdatePanel updates={updates} en={locale==="en"} blocked={blocked||dirty}/>
              <div className="setting-row"><div><div className="setting-title">{T("版本")}</div><div className="muted">CheersAI Note v{config.version}</div></div></div>
              <div className="setting-row"><div><div className="setting-title">{T("语言")}</div><div className="muted">{T("更改界面语言。")}</div></div>
                <select aria-label={T("语言")} value={locale} onChange={(e) => changeLocale(e.target.value as Locale)}>{LOCALES.map((l) => <option key={l.id} value={l.id}>{locale === "en" ? (l.id === "zh-CN" ? "Chinese (Simplified)" : "English") : l.label}</option>)}</select></div>
              <div className="setting-row"><div><div className="setting-title">{T("你的账户")}</div><div className="muted">{account.kind === "authenticated" ? (account.display_name || T("已登录")) : T("未登录（本地功能不受影响）")}</div></div><button onClick={onManage}>{T("管理")}</button></div>
              <div className="setting-row"><div><div className="setting-title">{T("获取帮助")}</div><div className="muted">{en ? "Submit feedback or contact us on WeChat." : "提交反馈，或通过微信联系我们。"}</div></div><FeedbackButton en={en} /></div>
              <div className="setting-row"><div><div className="setting-title">{T("清空缓存")}</div><div className="muted">{T("清理草稿与临时缓存（不影响笔记）。")}</div></div><button onClick={() => void invoke("draft_clear_all").then(() => flash(T("已清理缓存"))).catch(() => flash(T("清理失败")))}>{T("清理")}</button></div>
            </div>
          )}
          {tab === "appearance" && (
            <div className="settings-group">
              <label>{T("基础色")} <select value={theme.mode} onChange={(e) => changeTheme({ mode: e.target.value as ThemeConfig["mode"] })}><option value="system">{T("跟随系统")}</option><option value="light">{T("浅色")}</option><option value="dark">{T("深色")}</option></select></label>
              <label>{T("强调色")} <select value={theme.accent} onChange={(e) => changeTheme({ accent: e.target.value as ThemeConfig["accent"] })}><option value="brand">{T("品牌蓝")}</option><option value="purple">{T("紫")}</option><option value="green">{T("绿")}</option><option value="amber">{T("琥珀")}</option><option value="red">{T("红")}</option></select></label>
              <label>{T("按钮样式")} <select value={theme.buttonStyle} onChange={(e) => changeTheme({ buttonStyle: e.target.value as Theme["buttonStyle"] })}><option value="both">{T("图标 + 文字")}</option><option value="icon">{T("仅图标")}</option><option value="text">{T("仅文字")}</option></select></label>
              <FontPicker label={T("界面字体")} value={theme.fontUI} fonts={fonts} onChange={(v) => changeTheme({ fontUI: `"${v}", ${theme.fontUI.split(",").slice(1).join(",") || "sans-serif"}` })} />
              <FontPicker label={T("正文字体")} value={theme.fontBody} fonts={fonts} onChange={(v) => changeTheme({ fontBody: `"${v}", ${theme.fontBody.split(",").slice(1).join(",") || "serif"}` })} />
              <FontPicker label={T("等宽字体")} value={theme.fontMono} fonts={fonts} onChange={(v) => changeTheme({ fontMono: `"${v}", ${theme.fontMono.split(",").slice(1).join(",") || "monospace"}` })} />
              <label>{T("正文字号")} <NumberField min={12} max={24} value={theme.fontSize} onCommit={v=>changeTheme({fontSize:v})}/></label>
              <label>{T("行距")} <NumberField step={0.05} min={1} max={3} value={theme.lineHeight} onCommit={v=>changeTheme({lineHeight:v})}/></label>
              <label>{T("内容宽度")} <NumberField min={520} max={1100} step={20} value={theme.maxWidth} onCommit={v=>changeTheme({maxWidth:v})}/></label>
            </div>
          )}
          {tab === "editor" && <div className="settings-group">
              <label>{T("默认视图")} <select value={viewMode} onChange={(e) => setViewMode(e.target.value as ViewMode)}><option value="notes">{locale==="en"?"Notes":"清单体"}</option><option value="verbatim">{locale==="en"?"Transcript":"逐字原文"}</option><option value="source">{T("源码")}</option><option value="split">{T("分栏")}</option><option value="preview">{T("预览")}</option></select></label>
              <label>{T("显示行号")} <Toggle on={theme.showLineNumbers} onChange={(v) => changeTheme({ showLineNumbers: v })} /></label>
              <label>{T("自动补全英文字符/括号")} <Toggle on={theme.autoPunctuation} onChange={(v) => changeTheme({ autoPunctuation: v })} /></label>
            </div>}
          {tab === "files" && (
            <div className="settings-group">
              <p className="setup-hint">{en?"Defaults to Documents/CheersAI Note. Selections apply immediately. Typed paths validate on blur. Switching does not move files.":"默认保存到「文档/CheersAI Note」。选择目录立即生效，手输路径在离开输入框时验证。切换目录不会移动旧笔记。"}</p>
              <label>{T("笔记存储目录")} <input value={vault} disabled={checking||blocked} onChange={(e) => setVault(e.target.value)} onFocus={e=>e.currentTarget.dataset.initial=e.currentTarget.value} onBlur={e=>{if(e.currentTarget.dataset.initial!==e.target.value)void runCheck("vault",e.target.value)}} /></label>
              <div className="row-buttons"><button disabled={checking||blocked} onClick={() => void pick("vault")}>{T("选择…")}</button></div>
              <label>{T("录音目录")} <input value={audio} placeholder={T("默认：笔记存储目录/assets/recordings")} disabled={checking||blocked} onChange={(e) => setAudio(e.target.value)} onFocus={e=>e.currentTarget.dataset.initial=e.currentTarget.value} onBlur={e=>{if(e.currentTarget.dataset.initial!==e.target.value)void runCheck("audio",e.target.value)}} /></label>
              <div className="row-buttons"><button disabled={checking||blocked} onClick={() => void pick("audio")}>{T("选择…")}</button></div>
              <p className="setup-hint">{en?"Clear to use assets/recordings under Notes. Check tests saved paths with a temporary file.":"清空后离开输入框，恢复到笔记目录下的 assets/recordings。检查目录时会读写并删除临时文件。"}</p>
              <button disabled={checking} onClick={()=>void runCheck()}>{en?"Check saved folders":"检查已保存目录"}</button>
              <button onClick={() => void invoke("obsidian_open", { vault: null, file: null }).then(r=>setResult(r==="download"?(en?"Obsidian not found. Download page opened.":"未检测到 Obsidian，已打开下载页。"):(en?"Launch request sent to Obsidian.":"已向系统发出 Obsidian 启动请求。"))).catch((e) => flash(String(e)))}>{T("在 Obsidian 中打开")}</button>
            </div>
          )}
          {tab === "hotkeys" && <div className="settings-group"><ul className="hotkey-list">
            <li><span>{T("新建笔记")}</span><kbd>⌘N</kbd></li>
            <li><span>{T("打开文件")}</span><kbd>⌘O</kbd></li>
            <li><span>{T("保存")}</span><kbd>⌘S</kbd></li>
            <li><span>{T("录音 / 暂停 / 继续")}</span><kbd>⌘R</kbd></li>
            <li><span>{T("命令面板")}</span><kbd>⌘K</kbd></li>
          </ul></div>}
          {tab === "plugins" && (
            <div className="settings-group">
              <p className="setup-hint">{en?"Only transcription needs a speech pack. Leave the folder blank for automatic detection.":"仅录音转写需要语音包。资源目录留空时自动查找。"}</p>
              <div className="row-buttons"><GuideLink name="speech">{en?"Download speech pack · 169 MiB":"下载语音包 · 169 MiB"}</GuideLink><GuideLink name="advanced">{en?"More components":"其他组件"}</GuideLink></div>
              <details className="settings-help"><summary>{en?"How do I install and verify the speech pack?":"如何安装并验证语音包？"}</summary>
                <ol><li>{en?"Download the portable ZIP for Windows, macOS or Linux.":"下载 Windows、macOS、Linux 共用的 ZIP 数据包。"}</li>
                <li>{en?"Extract the ZIP and select the folder containing models or alignment-runtime.":"完整解压，点击「选择…」，选中包含 models 或 alignment-runtime 的文件夹。"}</li>
                <li>{en?"Refresh component status and test the microphone. Grant microphone and system audio permissions when prompted. Advanced features require additional components.":"刷新组件状态，测试麦克风，按系统提示授权麦克风或系统声音。基础包不含整句复核、对齐和分轨运行时。"}</li></ol>
                <small>SHA-256 · 547b096c661f2acf16d577392b02702e76e1e5881f9c7e869be96813d39e4150</small>
              </details>
              {components.map((c) => <div key={c.id} className="component-row"><span className={"dot " + (c.installed ? "ok" : "off")} />{T(c.label)} — {c.installed ? T("已安装") : T("未安装")}{c.reason && <small className="muted">{reasonText(c.reason)}</small>}</div>)}
              <label>{T("本地资源目录")} <input value={localRoot} disabled={checking||blocked} onChange={(e) => setLocalRoot(e.target.value)} onFocus={e=>e.currentTarget.dataset.initial=e.currentTarget.value} onBlur={e=>{if(e.currentTarget.dataset.initial!==e.target.value)void runCheck("local",e.target.value)}} /></label>
              <div className="row-buttons"><button disabled={checking||blocked} onClick={() => void pick("local")}>{T("选择…")}</button><button onClick={() => void invoke<typeof components>("component_list").then(setComponents)}>{T("刷新")}</button></div>
            </div>
          )}
          {tab==="skills" && <AgentSkills en={locale==="en"}/>}
          {tab==="ai" && <><ModelPanel en={locale==="en"}/><LibrarySettings state={sources}/></>}
        </section>
      </div>
    </div>
  );
}
