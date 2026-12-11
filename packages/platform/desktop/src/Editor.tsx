// 编辑器（D-012）：CodeMirror 6 源码 + Markdown 渲染预览（分栏 / 单栏切换）。
import { useEffect, useRef, useState } from "react";
import { useI18n } from "./i18n";
import { EditorState, Compartment } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { syntaxHighlighting, HighlightStyle, bracketMatching } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { oneDark } from "@codemirror/theme-one-dark";
import { marked } from "marked";
import type { ThemeConfig } from "./theme";

export const MEETING_TEMPLATE = `# 新会议

## 原文转写

## 清单体格式化

## AI推荐提问

## 全文内容摘要
`;

const lightHighlight = HighlightStyle.define([
  { tag: tags.heading1, fontSize: "1.6em", fontWeight: "700" },
  { tag: tags.heading2, fontSize: "1.3em", fontWeight: "600" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.link, color: "var(--accent)" },
  { tag: tags.monospace, fontFamily: "var(--font-mono)" },
]);

export type ViewMode = "source" | "split" | "preview";

type Props = {
  docId: string;
  content: string;
  theme: ThemeConfig;
  mode: ViewMode;
  onChange: (value: string) => void;
  lines?: { text: string; start: number }[];
  onSeek?: (sec: number) => void;
};

export default function Editor({ docId, content, theme, mode, onChange, lines = [], onSeek }: Props) {
  const { tr } = useI18n();
  const [splitPct, setSplitPct] = useState(50);
  function startSplit(e: React.MouseEvent) {
    e.preventDefault();
    const layout = (e.currentTarget as HTMLElement).parentElement!;
    const rect = layout.getBoundingClientRect();
    const move = (ev: MouseEvent) => {
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      setSplitPct(Math.max(20, Math.min(80, pct)));
    };
    const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); document.body.style.cursor = ""; };
    window.addEventListener("mousemove", move); window.addEventListener("mouseup", up); document.body.style.cursor = "col-resize";
  }
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const lineNumComp = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const dark = theme.mode === "dark" || (theme.mode === "system" && window.matchMedia?.("(prefers-color-scheme: dark)").matches);

  useEffect(() => {
    if (!host.current) return;
    const state = EditorState.create({
      doc: content,
      extensions: [
        lineNumComp.current.of(theme.showLineNumbers ? lineNumbers() : []), highlightActiveLine(), drawSelection(), history(), bracketMatching(),
        ...(theme.autoPunctuation ? [EditorView.inputHandler.of((view, from, to, text) => {
          // 英文标点自动补全成对（引用/括号）：仅当输入单引号/双引号时补全。
          if (text === '"' || text === "'") {
            view.dispatch({ changes: { from, to, insert: text + text }, selection: { anchor: from + 1 } });
            return true;
          }
          return false;
        })] : []),
        markdown(), syntaxHighlighting(lightHighlight),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorView.lineWrapping,
        EditorView.updateListener.of((u) => { if (u.docChanged) onChangeRef.current(u.state.doc.toString()); }),
        EditorView.theme({
          "&": { backgroundColor: "var(--bg)", color: "var(--text)", fontFamily: "var(--font-body)", fontSize: "var(--font-size)", lineHeight: "var(--line-height)", height: "100%" },
          ".cm-content": { maxWidth: "var(--max-width)", margin: "0 auto", padding: "var(--space-5) var(--space-4)" },
          ".cm-gutters": { backgroundColor: "var(--bg)", color: "var(--faint)", border: "none" },
          ".cm-activeLine": { backgroundColor: "transparent" },
          ".cm-cursor": { borderLeftColor: "var(--accent)" },
          "&.cm-focused": { outline: "none" },
        }),
        ...(dark ? [oneDark] : []),
      ],
    });
    const v = new EditorView({ state, parent: host.current });
    view.current = v;
    return () => { v.destroy(); view.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, dark]);

  // 行号开关即时生效（Compartment 重配置，不重建编辑器）。
  useEffect(() => {
    view.current?.dispatch({ effects: lineNumComp.current.reconfigure(theme.showLineNumbers ? lineNumbers() : []) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme.showLineNumbers]);

  // 外部内容变化（如 AI 写入段落）时同步到编辑器。
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    if (v.state.doc.toString() !== content) {
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: content } });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content]);

  const html = marked.parse(content, { async: false }) as string;
  // 为「原文转写」段的每个段落附加一个音频进度条（点击跳转对应音频位置）。
  const seekable = lines.length > 0 && !!onSeek;

  // BUGFIX：编辑器 host 常驻挂载（预览模式仅隐藏），避免模式切换时 DOM 被卸载
  // 而 effect 依赖未变导致 EditorView 丢失、源码区空白。与 Obsidian 保留滚动位置一致。
  return (
    <div className={`editor-layout mode-${mode}`}>
      <div className="editor-host" ref={host} style={{ display: mode === "preview" ? "none" : undefined, flexBasis: mode === "split" ? `${splitPct}%` : undefined }} />
      {mode === "split" && <div className="editor-divider" onMouseDown={startSplit} title={tr("拖动调整左右宽度")} />}
      {mode !== "source" && (
        <div className={"preview-wrap" + (seekable && mode === "preview" ? " seekable" : "")} onClick={(e) => {
          if (!seekable) return;
          const el = e.target as HTMLElement;
          const para = el.closest("p,li,h1,h2,h3,blockquote") as HTMLElement | null;
          if (!para) return;
          const t = (para.textContent || "").trim();
          if (!t) return;
          // 找与该段落最匹配的转写句，跳转其时间锚点。
          const hit = lines.find((l) => t.includes(l.text.slice(0, Math.min(12, l.text.length))) || l.text.slice(0, 12).includes(t.slice(0, 12)));
          if (hit) onSeek?.(hit.start / 1000);
        }}>
          <div className="preview-host" dangerouslySetInnerHTML={{ __html: html }} />
        </div>
      )}
    </div>
  );
}
