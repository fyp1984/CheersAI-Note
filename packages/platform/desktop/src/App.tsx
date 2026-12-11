// CheersAI Note 主界面（PRD v0.5 / DESIGN.md）。
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as tauriOpen, save as tauriSave } from "@tauri-apps/plugin-dialog";
import Editor, { MEETING_TEMPLATE, type ViewMode } from "./Editor";
import { applyTheme, loadTheme, saveTheme, type ThemeConfig } from "./theme";
import { PRIVACY_SUMMARY, PRIVACY_FULL } from "./privacy-policy";
import { marked } from "marked";
import logoUrl from "./assets/cheersai-logo.png";
import { useRecording } from "./useRecording";
import { useAudioPlayback } from "./useAudioPlayback";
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
  const h = `## ${heading}`;
  if (!content.includes(h)) return `${content}\n${h}\n\n${body}\n`;
  return content.replace(new RegExp(`(${h})[\\s\\S]*?(?=\\n## |$)`), `$1\n\n${body}\n`);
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
        <div className="about-logo" />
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
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [activeRel, setActiveRel] = useState<string | null>(null);
  const [content, setContent] = useState<string>(MEETING_TEMPLATE);
  const [dirty, setDirty] = useState(false);
  const [theme, setTheme] = useState<Theme | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("split");
  const [showSettings, setShowSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<string>("appearance");
  const [locale, setLocale] = useState<Locale>("zh-CN");
  const [showPalette, setShowPalette] = useState(false);
  const [toast, setToast] = useState("");
  const [showLogin, setShowLogin] = useState(false);
  const [showPrivacy, setShowPrivacy] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [loginState, setLoginState] = useState<{ kind: string; qr_content?: string | null }>({ kind: "anonymous" });
  const [serverUrl, setServerUrl] = useState("");
  const [menuOpen, setMenuOpen] = useState<string | null>(null);
  const [askNew, setAskNew] = useState(false);
  const [busy, setBusy] = useState("");
  const [splash, setSplash] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(240);
  const [absPath, setAbsPath] = useState("");
  const [sel, setSel] = useState<{ x: number; y: number; text: string } | null>(null);
  const contentRef = useRef(content); contentRef.current = content;

  const playback = useAudioPlayback();
  const recording = useRecording((text) => { setContent((prev) => writeSection(prev, "原文转写", text)); setDirty(true); });

  useEffect(() => { void loadTheme().then((t) => { const ext = { ...(t as Theme), ...DEFAULT_EXTRA }; setTheme(ext); applyTheme(ext); }); void refresh(); void invoke<string | null>("locale_get").then((v) => { if (v === "en" || v === "zh-CN") setLocale(v); }).catch(() => undefined); }, []);
  const i18n = makeI18n(locale);
  const T = (zh: string) => i18n.tr(zh);
  function changeLocale(l: Locale) { setLocale(l); void invoke("locale_set", { locale: l }).catch(() => undefined); }
  // 启动页：展示 slogan 约 1.4s 后进入主界面（有真实加载时稍长，避免闪烁）。
  useEffect(() => { const t = setTimeout(() => setSplash(false), 1400); return () => clearTimeout(t); }, []);
  const refresh = useCallback(async () => { try { setTree(await invoke<TreeNode[]>("note_tree")); } catch { /* preview */ } }, []);
  const flash = useCallback((m: string) => { setToast(m); window.setTimeout(() => setToast(""), 2800); }, []);

  const save = useCallback(async () => {
    if (!activeRel) { flash(T("请先新建或打开笔记")); return; }
    if (!dirty) { flash(T("已是最新")); return; }
    try { await invoke("note_save", { path: activeRel, content: contentRef.current }); setDirty(false); void invoke("draft_clear", { key: activeRel }).catch(() => undefined); flash(T("已保存")); void refresh(); } catch (e) { flash(String(e)); }
  }, [activeRel, dirty, flash, refresh]);

  const createNote = useCallback(async (title: string) => {
    setAskNew(false);
    try { const meta = await invoke<{ rel: string }>("note_new", { title, dir: null }); await refresh(); setActiveRel(meta.rel); setContent(await invoke<string>("note_open", { path: meta.rel })); setDirty(false); flash(T("已新建")); } catch (e) { flash(String(e)); }
  }, [flash, refresh]);

  const openNote = useCallback(async (rel: string) => {
    try {
      const disk = await invoke<string>("note_open", { path: rel });
      // 崩溃恢复：若有未清草稿且与磁盘不同，优先草稿并提示。
      let c = disk; let recovered = false;
      try { const draft = await invoke<string | null>("draft_take", { key: rel }); if (draft && draft !== disk) { c = draft; recovered = true; } } catch { /* noop */ }
      setContent(c); setActiveRel(rel); setDirty(recovered);
      try { const p = await invoke<{ path: string }>("note_props", { rel }); setAbsPath(p.path); } catch { setAbsPath(rel); }
      if (recovered) flash(T("已恢复未保存的草稿"));
    } catch (e) { flash(String(e)); }
  }, [flash]);

  const openFile = useCallback(async () => {
    try { const f = await openDialog({ multiple: false, filters: [{ name: "Markdown", extensions: ["md"] }] }); if (f) { setContent(await invoke<string>("note_open", { path: f })); setActiveRel(f); setDirty(false); } } catch (e) { flash(String(e)); }
  }, [flash]);

  const extractSection = (c: string, heading: string): string => {
    const m = c.match(new RegExp(`## ${heading}\\n([\\s\\S]*?)(?=\\n## |$)`));
    return m ? m[1].trim() : "";
  };
  const toggleRecord = useCallback(async () => {
    if (recording.state === "active") { await recording.pause(); return; }
    if (recording.state === "paused") { await recording.resume(); return; }
    if (recording.state === "idle") { recording.seed(extractSection(contentRef.current, "原文转写")); }
    await recording.start(true, true);
    setTimeout(() => { if (recording.error) setShowSettings(true); }, 300);
  }, [recording]);

  const stopRecord = useCallback(async () => {
    await recording.stop();
    try {
      // 用真实设备采样率加载，避免错误重采样造成杂音。
      const rate = await invoke<number>("replay_master_rate").catch(() => 16000);
      const raw = await invoke<ArrayBuffer>("replay_all");
      playback.load(raw, rate && rate > 0 ? rate : 16000);
      // 落盘为 WAV（正常保存，可在系统播放器打开）。
      const dir = await invoke<string | null>("audio_dir_get").catch(() => null);
      const slug = (activeRel ?? "recording").split("/").slice(-1)[0].replace(/\.md$/, "");
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      let target = `${slug}-${stamp}.wav`;
      if (dir) target = `${dir}/${target}`;
      else { const sv = await saveDialog({ defaultPath: target, filters: [{ name: "WAV", extensions: ["wav"] }] }); if (!sv) return; target = sv; }
      await invoke("replay_export_wav", { path: target });
      flash(`${T("录音已保存")}: ${target.split("/").slice(-1)[0]}`);
    } catch (e) { flash(String(e)); }
  }, [recording, playback, activeRel, flash]);

  const aiGenerate = useCallback(async (kind: "questions" | "checklist" | "summary") => {
    // 生成前校验：大模型配置 + Vault 脱敏（反馈要求）。
    try {
      const pre = await invoke<{ model_configured: boolean; vault_ready: boolean; message: string }>("ai_precheck");
      if (!pre.model_configured) { flash(pre.message); setSettingsTab("ai"); setShowSettings(true); return; }
      if (!pre.vault_ready) { flash(pre.message); setSettingsTab("ai"); setShowSettings(true); return; }
    } catch { /* precheck unavailable, continue */ }
    setBusy(kind);
    try {
      const cmd = kind === "questions" ? "ai_generate_questions" : kind === "checklist" ? "ai_generate_checklist" : "ai_generate_summary";
      const r = await invoke<{ section: string; content: string; count: number; engine: string }>(cmd, { content: contentRef.current });
      setContent((prev) => writeSection(prev, r.section, r.content));
      setDirty(true);
      flash(`已生成 ${r.count} 条「${r.section}」（${r.engine === "online" ? "在线模型·已脱敏" : "本地规则降级"}）`);
    } catch (e) { flash(String(e)); } finally { setBusy(""); }
  }, [flash]);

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

  // 自动保存草稿（防抖 800ms），异常关闭后可恢复。
  useEffect(() => {
    if (!activeRel) return;
    const t = setTimeout(() => { void invoke("draft_save", { key: activeRel, content: contentRef.current }).catch(() => undefined); }, 800);
    return () => clearTimeout(t);
  }, [content, activeRel]);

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

  function onPreviewMouseUp() {
    const s = window.getSelection();
    const text = s?.toString().trim();
    if (text && text.length > 0 && text.length < 200) {
      const range = s!.getRangeAt(0); const r = range.getBoundingClientRect();
      setSel({ x: r.left, y: r.bottom + 6, text });
    } else setSel(null);
  }
  async function addSensitive() { if (!sel) return; try { await invoke("vault_add_sensitive_term", { term: sel.text, category: "note-global" }); flash(T("已加入敏感词库")); } catch (e) { flash(String(e)); } setSel(null); }

  const changeTheme = useCallback((patch: Partial<Theme>) => {
    setTheme((prev) => { if (!prev) return prev; const next = { ...prev, ...patch }; applyTheme(next); void saveTheme(next as ThemeConfig); return next; });
  }, []);

  function startResize(e: React.MouseEvent) {
    e.preventDefault();
    const startX = e.clientX; const startW = sidebarWidth;
    const move = (ev: MouseEvent) => {
      const w = startW + ev.clientX - startX;
      if (w < 120) { setSidebarOpen(false); return; } // 拖到最小自动关闭
      setSidebarWidth(Math.max(160, Math.min(520, w)));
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
  const sI = bs !== "text", sT = bs !== "icon";

  const menus: Record<string, { label: string; run: () => void }[]> = {
    文件: [
      { label: `${T("新建笔记")}  ⌘N`, run: () => setAskNew(true) },
      { label: `${T("打开文件")}  ⌘O`, run: () => void openFile() },
      { label: `${T("保存")}  ⌘S`, run: () => void save() },
      { label: T("导出 PDF…"), run: () => void exportAs("pdf") },
      { label: T("导出 Word…"), run: () => void exportAs("word") },
      { label: T("导出 HTML…"), run: () => void exportAs("html") },
      { label: T("在 Obsidian 中打开"), run: () => void invoke("obsidian_open", { vault: null, file: activeRel }) },
    ],
    编辑: [{ label: T("撤销"), run: () => document.execCommand("undo") }, { label: T("重做"), run: () => document.execCommand("redo") }],
    视图: [
      { label: T("源码"), run: () => setViewMode("source") },
      { label: T("分栏"), run: () => setViewMode("split") },
      { label: T("预览"), run: () => setViewMode("preview") },
      { label: sidebarOpen ? T("关闭文件树") : T("显示文件树"), run: () => setSidebarOpen((v) => !v) },
      { label: `${T("命令面板")}  ⌘K`, run: () => setShowPalette(true) },
    ],
    插入: [
      { label: T("清单体格式化"), run: () => void aiGenerate("checklist") },
      { label: T("AI推荐提问"), run: () => void aiGenerate("questions") },
      { label: T("全文内容摘要"), run: () => void aiGenerate("summary") },
    ],
    工具: [
      { label: recording.state === "active" ? T("暂停录音") : recording.state === "paused" ? T("继续录音") : T("开始录音"), run: () => void toggleRecord() },
      { label: T("停止录音"), run: () => void stopRecord() },
      { label: T("设置"), run: () => setShowSettings(true) },
    ],
    帮助: [{ label: T("关于 CheersAI Note"), run: () => setShowAbout(true) }, { label: T("隐私协议"), run: () => setShowPrivacy(true) }],
  };

  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

  return (
    <I18nContext.Provider value={i18n}>
    <div className="app-shell">
      <header className="titlebar">
        <div className="brand-mini" title="CheersAI Note"><span className="brand-mini__mark" /></div>
        <span className="topbar-slogan"><span>{T("不止安心地记录")}</span><span>{T("更能智慧地提问")}</span></span>
        <nav className="menubar" onMouseLeave={() => setMenuOpen(null)}>
          {Object.keys(menus).map((name) => {
            const nameKey: Record<string,string> = {"文件":"file","编辑":"edit","视图":"view","插入":"insert","工具":"tools","帮助":"help"};
            return (
            <div key={name} className="menu-item">
              <button className="menu-label" onClick={() => setMenuOpen(menuOpen === name ? null : name)}>{i18n.t(nameKey[name])}</button>
              {menuOpen === name && <div className="menu-dropdown">{menus[name].map((it) => <button key={it.label} onClick={() => { setMenuOpen(null); it.run(); }}>{it.label}</button>)}</div>}
            </div>
            );
          })}
        </nav>
        <div className="titlebar-actions"><button className="icon-btn" title={T("命令面板")} onClick={() => setShowPalette(true)}>⌘K</button></div>
      </header>

      {/* 播放条（Pear Note 风格）：录音状态 + 停止 + 拖动播放 */}
      <div className="playbar">
        <button className={"playbar-rec" + (recording.state === "active" || recording.state === "paused" ? " active" : "")} onClick={() => void toggleRecord()} title={recording.state === "active" ? T("暂停") : recording.state === "paused" ? T("继续") : T("录音")}>
          {recording.state === "active" ? "⏸" : recording.state === "paused" ? "▶" : "●"}
        </button>
        <button className="icon-btn" onClick={() => void stopRecord()} title={T("停止录音")}>■</button>
        <span className="playbar-time">{mmss(recording.state !== "idle" ? recording.seconds : playback.position)} / {playback.duration ? mmss(playback.duration) : mmss(recording.seconds)}</span>
        <button className="icon-btn" onClick={() => playback.toggle()} disabled={!playback.duration} title={playback.playing ? T("暂停播放") : T("播放")}>{playback.playing ? "⏸" : "▶"}</button>
        <input className="playbar-seek" type="range" min={0} max={Math.max(playback.duration, 0.1)} step={0.1}
          value={recording.state !== "idle" ? recording.seconds : playback.position}
          onChange={(e) => playback.seek(Number(e.target.value))} />
        <label className="playbar-speed">{T("速度")}
          <select defaultValue={1} onChange={(e) => playback.setRate(Number(e.target.value))}>
            {[0.75, 1, 1.25, 1.5, 2].map((v) => <option key={v} value={v}>{v}×</option>)}
          </select>
        </label>
        {recording.error && <span className="playbar-err">{recording.error}</span>}
      </div>

      <div className="toolbar">
        <button onClick={() => setAskNew(true)}>{sI && "＋"} {sT && i18n.t("newNote")}</button>
        <button onClick={() => void openFile()}>{sI && "📂"} {sT && i18n.t("open")}</button>
        <button onClick={() => void save()}>{sI && "💾"} {sT && i18n.t("save") + (dirty ? " •" : "")}</button>
        <span className="toolbar-sep" />
        <button disabled={!!busy} onClick={() => void aiGenerate("questions")}>{sI && "❓"} {sT && i18n.t("ask")}</button>
        <button disabled={!!busy} onClick={() => void aiGenerate("checklist")}>{sI && "☑"} {sT && i18n.t("checklist")}</button>
        <button disabled={!!busy} onClick={() => void aiGenerate("summary")}>{sI && "≡"} {sT && i18n.t("summary")}</button>
        <span className="toolbar-spacer" />
        <div className="view-toggle">
          <button className={viewMode === "source" ? "active" : ""} onClick={() => setViewMode("source")}>{i18n.t("source")}</button>
          <button className={viewMode === "split" ? "active" : ""} onClick={() => setViewMode("split")}>{i18n.t("split")}</button>
          <button className={viewMode === "preview" ? "active" : ""} onClick={() => setViewMode("preview")}>{i18n.t("preview")}</button>
        </div>
      </div>

      <main className="main">
        {sidebarOpen && (
          <aside className="sidebar" style={{ width: sidebarWidth }}>
            <FileTree
              tree={tree} activeRel={activeRel}
              onOpen={(rel) => void openNote(rel)} onChanged={() => void refresh()} flash={flash}
              onClose={() => setSidebarOpen(false)}
              onSettings={() => setShowSettings(true)}
              onLogin={() => { setShowLogin(true); void invoke<{ kind: string }>("login_state").then(setLoginState).catch(() => undefined); void invoke<string>("login_server_get").then(setServerUrl).catch(() => undefined); }}
              loggedIn={loginState.kind === "authenticated"}
            />
            <div className="sidebar-resizer" onMouseDown={(e) => startResize(e)} />
          </aside>
        )}
        <section className="editor-pane" onMouseUp={() => onPreviewMouseUp()}>
          <Editor docId={activeRel ?? "new"} content={content} theme={theme} mode={viewMode} onChange={(v) => { setContent(v); setDirty(true); }} lines={recording.lines} onSeek={(s) => playback.seek(s)} />
        </section>
      </main>

      <footer className="statusbar">
        <button className="privacy-badge" onClick={() => setShowPrivacy(true)}>{i18n.t("localPrivacy")}</button>
        <span className="status-spacer" />
        {activeRel && <span className="status-path" title={absPath}>{absPath || activeRel}</span>}
        {activeRel && absPath && <button className="icon-btn" title={T("复制绝对路径")} onClick={() => { void navigator.clipboard.writeText(absPath); flash("已复制绝对路径"); }}>⧉</button>}
        {!activeRel && <span>{i18n.t("unsavedNote")}</span>}
        <span>{content.length} {i18n.t("words")}</span>
        <span>{dirty ? i18n.t("notSaved") : i18n.t("saved")}</span>
      </footer>

      {askNew && <Prompt title={T("新建笔记")} initial={T("新笔记")} onOk={(t) => void createNote(t)} onCancel={() => setAskNew(false)} />}

      {showPalette && (
        <div className="palette" onClick={() => setShowPalette(false)}>
          <div className="palette-box" onClick={(e) => e.stopPropagation()}>
            <input autoFocus placeholder={T("输入命令…")} onKeyDown={(e) => { if (e.key === "Escape") setShowPalette(false); if (e.key === "Enter") { const v = (e.target as HTMLInputElement).value; setShowPalette(false); if (v.includes("新建")) setAskNew(true); else if (v.includes("保存")) void save(); else if (v.includes("设置")) setShowSettings(true); else if (v.includes("录音")) void toggleRecord(); else if (v.includes("隐私")) setShowPrivacy(true); else if (v.includes("打开")) void openFile(); } }} />
            <ul><li onClick={() => { setShowPalette(false); setAskNew(true); }}>{T("新建笔记")} ⌘N</li><li onClick={() => { setShowPalette(false); void openFile(); }}>{T("打开文件")} ⌘O</li><li onClick={() => { setShowPalette(false); void save(); }}>{T("保存")} ⌘S</li><li onClick={() => { setShowPalette(false); void toggleRecord(); }}>{T("录音/暂停")} ⌘R</li><li onClick={() => { setShowPalette(false); setShowSettings(true); }}>{T("设置")}</li><li onClick={() => { setShowPalette(false); setShowAbout(true); }}>{T("关于")}</li><li onClick={() => { setShowPalette(false); setShowPrivacy(true); }}>{T("隐私协议")}</li></ul>
          </div>
        </div>
      )}

      <SettingsModal open={showSettings} onClose={() => setShowSettings(false)} theme={theme} changeTheme={changeTheme} flash={flash} viewMode={viewMode} setViewMode={setViewMode} initialTab={settingsTab} locale={locale} changeLocale={changeLocale} />

      {showAbout && (
        <div className="modal" onClick={() => setShowAbout(false)}>
          <div className="modal-box about-box" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head"><h2>{T("关于")}</h2><button className="icon-btn" onClick={() => setShowAbout(false)}>✕</button></div>
            <About />
            <div className="modal-subhead"><h3>{T("隐私政策")}</h3></div>
            <div className="privacy-summary">{PRIVACY_SUMMARY.map((r) => <div key={r.item}><strong>{r.item}</strong>：{r.collected} — {r.detail}</div>)}</div>
            <pre className="privacy-full">{PRIVACY_FULL}</pre>
          </div>
        </div>
      )}

      {showLogin && (
        <div className="modal" onClick={() => setShowLogin(false)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head"><h2>{T("登录")}</h2><button className="icon-btn" onClick={() => setShowLogin(false)}>✕</button></div>
            <p className="muted">{T("不登录也能使用全部本地功能。")}</p>
            <fieldset><legend>{T("服务端地址")}</legend><label>{T("地址")} <input value={serverUrl} placeholder="https://your-server" onChange={(e) => setServerUrl(e.target.value)} /></label><button onClick={() => void invoke("login_server_set", { url: serverUrl }).then(() => flash("已保存")).catch((e) => flash(String(e)))}>{T("保存")}</button></fieldset>
            <fieldset><legend>{T("微信扫码登录")}</legend><button onClick={() => void invoke<string>("login_wechat_qr").then((qr) => { setLoginState({ kind: "qr_pending", qr_content: qr }); flash(T("请用微信扫码")); }).catch((e) => flash(String(e)))}>{T("获取二维码")}</button>{loginState.qr_content && <div className="qr-box">{loginState.qr_content}</div>}<button onClick={() => void invoke<{ kind: string }>("login_wechat_poll").then((st) => { setLoginState(st); flash(st.kind === "authenticated" ? T("已登录") : T("等待确认")); }).catch((e) => flash(String(e)))}>{T("确认登录")}</button></fieldset>
            <p className="muted">{T("GitHub、手机号：后续支持")}</p>
          </div>
        </div>
      )}

      {showPrivacy && (
        <div className="modal" onClick={() => setShowPrivacy(false)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head"><h2>{T("隐私政策")}</h2><button className="icon-btn" onClick={() => setShowPrivacy(false)}>✕</button></div>
            <div className="privacy-summary">{PRIVACY_SUMMARY.map((r) => <div key={r.item}><strong>{r.item}</strong>：{r.collected} — {r.detail}</div>)}</div>
            <pre className="privacy-full">{PRIVACY_FULL}</pre>
          </div>
        </div>
      )}

      {sel && (
        <div className="sel-pop" style={{ left: sel.x, top: sel.y }}>
          <button onClick={() => { void navigator.clipboard.writeText(sel.text); flash(T("已复制")); setSel(null); }}>{T("复制")}</button>
          <button onClick={() => void addSensitive()}>{T("加入敏感词库")}</button>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
    </I18nContext.Provider>
  );
}

type SkillInfo = { id: string; name: string; version: string; format: string; content: string; source: string };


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

function SettingsModal({ open, onClose, theme, changeTheme, flash, viewMode, setViewMode, initialTab, locale, changeLocale }: {
  open: boolean; onClose: () => void; theme: Theme; changeTheme: (p: Partial<Theme>) => void; flash: (m: string) => void; viewMode: ViewMode; setViewMode: (m: ViewMode) => void; initialTab?: string; locale: Locale; changeLocale: (l: Locale) => void;
}) {
  const [tab, setTab] = useState<"about" | "appearance" | "editor" | "files" | "hotkeys" | "plugins" | "skills" | "ai">((initialTab as never) || "appearance");
  useEffect(() => { if (open && initialTab) setTab(initialTab as never); }, [open, initialTab]);
  const [components, setComponents] = useState<{ id: string; label: string; installed: boolean; reason: string | null }[]>([]);
  const [localRoot, setLocalRoot] = useState("");
  const [vault, setVault] = useState("");
  const [audio, setAudio] = useState("");
  const [modelMode, setModelMode] = useState<"rules" | "local" | "online">("online");
  const [endpoint, setEndpoint] = useState("");
  const [modelId, setModelId] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [hasKey, setHasKey] = useState(false);
  const [testResult, setTestResult] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [modelLoading, setModelLoading] = useState(false);
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [activeSkill, setActiveSkill] = useState<SkillInfo | null>(null);
  const [skillDraft, setSkillDraft] = useState("");
  const [fonts, setFonts] = useState<string[]>([]);
  const [autoUpdate, setAutoUpdate] = useState(true);
  const [loginKind, setLoginKind] = useState("anonymous");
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
  const skillLabel = (s: SkillInfo) => {
    const map: Record<string, string> = {
      "better-notes": "Better Notes",
      "yitang-checklist-notes": locale === "en" ? "Checklist notes" : s.name,
      "socratic-question": locale === "en" ? "Socratic questions" : s.name,
    };
    return locale === "en" ? (map[s.id] ?? s.name) : s.name;
  };
  const settingsI18n = (label: string) => {
    const map: Record<string,string> = { "关于":"about","外观":"appearance","编辑器":"editorTab","文件与链接":"filesLinks","快捷键":"hotkeys","核心插件":"corePlugins","技能":"skills","AI 与模型":"aiModel" };
    return i18n.t(map[label] ?? label);
  };

  useEffect(() => {
    if (!open) return;
    if (tab === "plugins" || tab === "files") {
      void invoke<typeof components>("component_list").then(setComponents).catch(() => undefined);
      void invoke<string | null>("component_local_root").then((v) => setLocalRoot(v ?? "")).catch(() => undefined);
      void invoke<string>("vault_path").then(setVault).catch(() => undefined);
      void invoke<string | null>("audio_dir_get").then((v) => setAudio(v ?? "")).catch(() => undefined);
    }
    if (tab === "ai") {
      void invoke<boolean>("model_key_has").then(setHasKey).catch(() => undefined);
      void invoke<{ model: { mode: string; endpoint: string; model_id: string } }>("config_load", { sessionId: null }).then((c) => { if (c?.model) { setModelMode(c.model.mode as typeof modelMode); setEndpoint(c.model.endpoint); setModelId(c.model.model_id); } }).catch(() => undefined);
    }
    if (tab === "skills") { void invoke<SkillInfo[]>("skill_list").then((s) => { setSkills(s); if (s[0]) { setActiveSkill(s[0]); setSkillDraft(s[0].content); } }).catch(() => undefined); }
    if (tab === "appearance") { void invoke<string[]>("list_fonts").then(setFonts).catch(() => setFonts([])); }
    if (tab === "about") { void invoke<{ kind: string }>("login_state").then((s) => setLoginKind(s.kind)).catch(() => undefined); }
  }, [open, tab]);

  if (!open) return null;
  const tabs: [typeof tab, string][] = [["about", "关于"], ["appearance", "外观"], ["editor", "编辑器"], ["files", "文件与链接"], ["hotkeys", "快捷键"], ["plugins", "核心插件"], ["skills", "技能"], ["ai", "AI 与模型"]];

  async function pick(target: "local" | "vault" | "audio") {
    const p = await openDialog({ directory: true, multiple: false }); if (!p) return;
    if (target === "local") setLocalRoot(p); else if (target === "vault") setVault(p); else setAudio(p);
  }
  async function applyLocal() { try { await invoke("component_set_local_root", { dir: localRoot }); setComponents(await invoke<typeof components>("component_list")); flash(T("已应用本地资源")); } catch (e) { flash(String(e)); } }
  async function applyVault() { try { const p = await invoke<string>("vault_set", { dir: vault }); flash(T("已切换 vault：") + p); } catch (e) { flash(String(e)); } }
  function validateEndpoint(ep: string): string | null {
    const v = ep.trim();
    if (!v) return "请填写服务端点（例如 https://api.openai.com/v1/chat/completions）";
    if (!/^https?:\/\//.test(v)) return "端点格式错误：需以 https:// 或 http:// 开头";
    if (!v.startsWith("https://") && !v.startsWith("http://127.0.0.1") && !v.startsWith("http://localhost")) return "出于安全，远程端点须为 https";
    return null;
  }
  async function saveModel() {
    const epErr = validateEndpoint(endpoint); if (epErr) { flash(epErr); return; }
    if (!modelId.trim()) { flash("请选择或填写模型名称"); return; }
    try {
      const cfg = await invoke<Record<string, unknown>>("config_load", { sessionId: null });
      const next = { ...cfg, model: { ...(cfg.model as object), mode: modelMode, endpoint: endpoint.trim(), model_id: modelId.trim() } };
      await invoke("config_save", { cfg: next, sessionId: null });
      if (apiKey.trim()) { await invoke("model_key_set", { key: apiKey }); setHasKey(true); setApiKey(""); }
      flash(T("模型配置已保存"));
    } catch (e) { flash(String(e)); }
  }
  async function testModel() {
    const epErr = validateEndpoint(endpoint); if (epErr) { setTestResult(epErr); return; }
    setTestResult(T("测试中…"));
    try { setTestResult(await invoke<string>("model_test", { endpoint })); } catch (e) { setTestResult(String(e)); }
  }
  async function fetchModels() {
    const epErr = validateEndpoint(endpoint); if (epErr) { flash(epErr); return; }
    setModelLoading(true);
    try { const list = await invoke<string[]>("model_list", { endpoint, apiKey: apiKey || null }); setModels(list); if (list.length) flash(`已加载 ${list.length} 个模型`); else flash("未返回模型（请检查 Key/端点）"); }
    catch (e) { flash(String(e)); } finally { setModelLoading(false); }
  }
  async function importSkill() { try { const d = await openDialog({ directory: true, multiple: false }); if (!d) { flash(T("未选择目录（浏览器预览不支持）")); return; } const s = await invoke<SkillInfo>("skill_import", { srcDir: d }); flash(`已导入 ${s.name}`); const list = await invoke<SkillInfo[]>("skill_list"); setSkills(list); } catch (e) { flash(String(e)); } }
  async function saveSkill() { if (!activeSkill) return; try { await invoke("skill_save", { id: activeSkill.id, content: skillDraft }); flash(T("技能已保存")); const list = await invoke<SkillInfo[]>("skill_list"); setSkills(list); } catch (e) { flash(String(e)); } }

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
          {tabs.map(([id, label]) => <button key={id} className={tab === id ? "active" : ""} onClick={() => setTab(id)}>{settingsI18n(label)}</button>)}
        </aside>
        <section className="settings-content">
          <div className="settings-head" onMouseDown={startDrag}><h2>{settingsI18n(tabs.find(([id]) => id === tab)?.[1] ?? "")}</h2><button className="icon-btn" onMouseDown={(e)=>e.stopPropagation()} onClick={onClose}>✕</button></div>
          {tab === "about" && (
            <div className="settings-group about-settings">
              <About />
              <div className="setting-row"><div><div className="setting-title">{T("版本")}</div><div className="muted">CheersAI Note v1.0.0</div></div><button>{T("检查更新")}</button></div>
              <div className="setting-row"><div><div className="setting-title">{T("自动更新")}</div><div className="muted">{T("关闭后将不会自动更新。")}</div></div><Toggle on={autoUpdate} onChange={setAutoUpdate} /></div>
              <div className="setting-row"><div><div className="setting-title">{T("语言")}</div><div className="muted">{T("更改界面语言。")}</div></div>
                <select value={locale} onChange={(e) => changeLocale(e.target.value as Locale)}>{LOCALES.map((l) => <option key={l.id} value={l.id}>{locale === "en" ? (l.id === "zh-CN" ? "Chinese (Simplified)" : "English") : l.label}</option>)}</select></div>
              <div className="setting-row"><div><div className="setting-title">{T("你的账户")}</div><div className="muted">{loginKind === "authenticated" ? T("已登录") : T("未登录（本地功能不受影响）")}</div></div><button onClick={() => flash(T("在左下角登录按钮处登录"))}>{T("管理")}</button></div>
              <div className="setting-row"><div><div className="setting-title">{T("获取帮助")}</div><div className="muted">{T("查看使用帮助与文档。")}</div></div><button onClick={() => flash(T("帮助文档：见项目 README"))}>{T("打开")}</button></div>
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
              <label>{T("正文字号")} <input type="number" min={12} max={24} value={theme.fontSize} onChange={(e) => changeTheme({ fontSize: Number(e.target.value) })} /></label>
              <label>{T("行距")} <input type="number" step={0.05} min={1} max={3} value={theme.lineHeight} onChange={(e) => { let v = Number(e.target.value); if (!isFinite(v)) return; v = Math.max(1, Math.min(3, v)); changeTheme({ lineHeight: v }); }} /></label>
              <label>{T("内容宽度")} <input type="number" min={520} max={1100} step={20} value={theme.maxWidth} onChange={(e) => changeTheme({ maxWidth: Number(e.target.value) })} /></label>
            </div>
          )}
          {tab === "editor" && <div className="settings-group">
              <label>{T("默认视图")} <select value={viewMode} onChange={(e) => setViewMode(e.target.value as ViewMode)}><option value="source">{T("源码")}</option><option value="split">{T("分栏")}</option><option value="preview">{T("预览")}</option></select></label>
              <label>{T("显示行号")} <Toggle on={theme.showLineNumbers} onChange={(v) => changeTheme({ showLineNumbers: v })} /></label>
              <label>{T("自动补全英文字符/括号")} <Toggle on={theme.autoPunctuation} onChange={(v) => changeTheme({ autoPunctuation: v })} /></label>
            </div>}
          {tab === "files" && (
            <div className="settings-group">
              <label>{T("vault 路径")} <input value={vault} onChange={(e) => setVault(e.target.value)} /></label>
              <div className="row-buttons"><button onClick={() => void pick("vault")}>{T("选择…")}</button><button onClick={() => void applyVault()}>{T("应用（不迁移旧文件）")}</button></div>
              <label>{T("录音目录")} <input value={audio} placeholder={T("默认 vault/assets")} onChange={(e) => setAudio(e.target.value)} /></label>
              <div className="row-buttons"><button onClick={() => void pick("audio")}>{T("选择…")}</button><button onClick={() => void invoke("audio_dir_set", { dir: audio }).then(() => flash(T("录音目录已保存"))).catch((e) => flash(String(e)))}>{T("应用")}</button></div>
              <button onClick={() => void invoke("obsidian_open", { vault: null, file: null }).then(() => flash(T("已尝试调起 Obsidian"))).catch((e) => flash(String(e)))}>{T("在 Obsidian 中打开")}</button>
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
              {components.map((c) => <div key={c.id} className="component-row"><span className={"dot " + (c.installed ? "ok" : "off")} />{T(c.label)} — {c.installed ? T("已安装") : T("未安装")}{c.reason && <small className="muted">{reasonText(c.reason)}</small>}</div>)}
              <label>{T("本地资源目录")} <input value={localRoot} onChange={(e) => setLocalRoot(e.target.value)} /></label>
              <div className="row-buttons"><button onClick={() => void pick("local")}>{T("选择…")}</button><button onClick={() => void applyLocal()}>{T("应用")}</button><button onClick={() => void invoke<typeof components>("component_list").then(setComponents)}>{T("刷新")}</button></div>
            </div>
          )}
          {tab === "skills" && (
            <div className="settings-group skills-layout">
              <div className="skills-list">
                {skills.map((s) => <button key={s.id} className={"skill-item" + (activeSkill?.id === s.id ? " active" : "")} onClick={() => { setActiveSkill(s); setSkillDraft(s.content); }}>{skillLabel(s)}<span className="muted"> · {s.source === "builtin" ? T("内置") : T("用户")}</span></button>)}
              </div>
              <div className="skills-editor">
                <textarea value={skillDraft} onChange={(e) => setSkillDraft(e.target.value)} spellCheck={false} />
                <div className="row-buttons"><button onClick={() => void saveSkill()} disabled={!activeSkill}>{T("保存")}</button><button onClick={() => void importSkill()}>{T("导入技能…")}</button><button onClick={() => activeSkill && setSkillDraft(activeSkill.content)}>{T("还原")}</button></div>
              </div>
            </div>
          )}
          {tab === "ai" && (
            <div className="settings-group">
              <label>{T("模型来源")} <select value={modelMode} onChange={(e) => setModelMode(e.target.value as typeof modelMode)}><option value="online">{T("在线大模型")}</option><option value="rules">{T("本地规则")}</option><option value="local">{T("本地大模型（可选安装）")}</option></select></label>
              <label>{T("服务端点")} <input value={endpoint} placeholder="https://api.openai.com/v1/chat/completions" onChange={(e) => setEndpoint(e.target.value)} /></label>
              <label>{T("模型名")} <input list="model-options" value={modelId} placeholder={T("点右侧刷新从服务器加载")} onChange={(e) => setModelId(e.target.value)} /></label>
              <datalist id="model-options">{models.map((m) => <option key={m} value={m} />)}</datalist>
              <label>API Key <input type="password" value={apiKey} placeholder={hasKey ? T("已保存（系统钥匙串）") : T("存入系统钥匙串")} onChange={(e) => setApiKey(e.target.value)} /></label>
              <div className="row-buttons"><button onClick={() => void saveModel()}>{T("保存配置")}</button><button onClick={() => void testModel()}>{T("测试连通性")}</button><button onClick={() => void fetchModels()} disabled={modelLoading}>{modelLoading ? T("加载中…") : T("刷新模型列表")}</button></div>
              {testResult && <p className="hint">{testResult}</p>}
              <p className="muted">{T("在线模型调用前必经 Vault 脱敏；未配置 Vault 会自动降级为本地规则引擎。")}</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
