import { EditorTools } from "./EditorTools";
import { useEditorSelection } from "./EditorSelection";
import { useRecordingFollow } from "./useRecordingFollow";
import { Reading, sections, withoutQuestions } from "./Reading";
import type { Block } from "./useReplay";
// 编辑器（D-012）：CodeMirror 6 源码 + Markdown 渲染预览（分栏 / 单栏切换）。
import { useEffect, useRef, useState } from "react";
import { useI18n } from "./i18n";
import { EditorState, Compartment, Transaction } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { codeFolding, syntaxHighlighting, HighlightStyle, bracketMatching } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { oneDark } from "@codemirror/theme-one-dark";
import { MarkdownPreview } from "./PolicyPreview";
import { TranscriptPreview } from "./TranscriptPreview";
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

export type ViewMode = "notes" | "verbatim" | "source" | "split" | "preview";

type Props = {
  recording?: boolean;
  onThemeChange?: (patch:Partial<ThemeConfig>)=>void;
  docId: string;
  content: string;
  theme: ThemeConfig;
  mode: ViewMode;
  en:boolean;
  onChange: (value: string) => void;
  lines?: Block[];
  position:number;
  onSeek?: (sec: number, block: Block) => void;
};

export default function Editor({ docId, content, theme, mode, en, onChange, lines = [], onSeek,position,recording=false,onThemeChange }: Props) {
  const { tr } = useI18n();
  const [splitPct, setSplitPct] = useState(50);
  const savedSplit = useRef(50);
  function resizeSource(value: number) {
    const next = Math.max(20, Math.min(80, Math.round(value)));
    setSplitPct(next);
    savedSplit.current = next;
  }
  function toggleSource() {
    setSplitPct(splitPct ? 0 : savedSplit.current);
  }
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const root=useRef<HTMLDivElement>(null);
  const selection=useEditorSelection(view,JSON.stringify([docId,mode]),en,recording);
  const updating = useRef(false);
  useEffect(()=>{
    const format=(e:Event)=>{
      const v=view.current;
      if(!v)return;
      const marker=(e as CustomEvent<string>).detail;
      const {from,to}=v.state.selection.main;
      v.dispatch({changes:{from,to,insert:marker+v.state.sliceDoc(from,to)+marker},
        selection:{anchor:from+marker.length,head:to+marker.length}});
      v.focus();
    };
    window.addEventListener("note-format",format);
    const locate=(e:Event)=>{
      const line=(e as CustomEvent<string>).detail;
      requestAnimationFrame(()=>{
        const v=view.current;if(!v)return;
        const doc=v.state.doc;
        const hits=[];
        for(let i=1;i<=doc.lines;i++)if(doc.line(i).text===line)hits.push(doc.line(i));
        if(hits.length!==1)return;
        const {from,to}=hits[0];v.dispatch({selection:{anchor:from,head:to},scrollIntoView:true});v.focus();
      });
    };
    window.addEventListener("locate-note-text",locate);
    return ()=>{window.removeEventListener("note-format",format);window.removeEventListener("locate-note-text",locate);};
  },[]);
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
          const close:Record<string,string>={'"':'"',"'":"'","(":")","[":"]","{":"}"};
          if (Object.hasOwn(close,text)) {
            view.dispatch({ changes: { from, to, insert: text + close[text] }, selection: { anchor: from + 1 } });
            return true;
          }
          return false;
        })] : []),
        codeFolding(),markdown(), syntaxHighlighting(lightHighlight),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorView.lineWrapping,
        EditorView.updateListener.of((u) => { if (u.docChanged && !updating.current) onChangeRef.current(u.state.doc.toString()); }),
        EditorView.theme({
          "&": { backgroundColor: "var(--bg)", color: "var(--text)", fontFamily: "var(--font-body)", fontSize: "var(--font-size)", lineHeight: "var(--line-height)", height: "100%" },
          ".cm-scroller": { fontFamily:"var(--font-body)", lineHeight:"var(--line-height)" },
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
  }, [docId, dark, theme.autoPunctuation]);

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
      updating.current=true;
      try { const previous=v.state.doc.toString();
        let from=0, tail=0;
        const size=Math.min(previous.length,content.length);
        while(from<size && previous.charCodeAt(from)===content.charCodeAt(from))from++;
        while(tail<size-from && previous.charCodeAt(previous.length-1-tail)===content.charCodeAt(content.length-1-tail))tail++;
        v.dispatch({ changes: { from, to: previous.length-tail, insert: content.slice(from,content.length-tail) },
          annotations:Transaction.addToHistory.of(!recording) }); } finally { updating.current=false; }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content]);

  const raw=recording?sections(content).find(s=>s.name==="原文转写"):undefined;
  useRecordingFollow(root,view,recording,JSON.stringify([docId,mode,dark,theme.autoPunctuation,!!splitPct]),
    content,raw && raw.from+raw.body.trimEnd().length);
  const reading = mode!=="source" && mode!=="split";
  // Only suppress metadata on the reading surface. Source and disk stay intact.
  const doc=content.replace(/^\uFEFF?---[ \t]*\r?\n(?=[^\n]*[\w-]+:)[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/,"");
  const visible=withoutQuestions(doc);
  const parts=sections(visible);
  const section=parts.find(s=>s.name==="原文转写");
  const addenda=parts.filter(s=>s.name==="清单体格式化" && s.body.trim());
  const generated=parts.filter(s=>s.name==="智能笔记"&&s.body.trim());
  const summaries=parts.filter(s=>s.name==="全文内容摘要"&&s.body.trim());
  const hide=parts.filter(s=>["清单体格式化","智能笔记","全文内容摘要"].includes(s.name));
  function remaining(start:number,end:number){
    let out=visible.slice(start,end);
    for(const h of [...hide].reverse()){
      if(h.start>=start&&h.to<=end)out=out.slice(0,h.start-start)+out.slice(h.to-start);
    }
    return out;
  }
  const displayText=(value:string)=>{
    const display=en?value.replace(/^## 全文内容摘要[ \t]*$/gm,"## Summary"):value;
    return en && docId==="new" ? display.replace(/^# 新会议(?=\r?\n)/,"# New meeting"):display;
  };
  const before=remaining(0,section?.start??visible.length);
  const after=section?remaining(section.to,visible.length):"";
  // BUGFIX：编辑器 host 常驻挂载（预览模式仅隐藏），避免模式切换时 DOM 被卸载
  // 而 effect 依赖未变导致 EditorView 丢失、源码区空白。与 Obsidian 保留滚动位置一致。
  return (
    <div className="note-workspace" ref={root} onMouseUp={e=>e.stopPropagation()}>
      <EditorTools key={JSON.stringify([docId,mode])} root={root} view={view} source={mode==="source"} content={content}
        theme={theme} onThemeChange={onThemeChange} recording={recording} en={en}/>
      {selection.popup}
    <div className={`editor-layout mode-${mode}`} onContextMenu={selection.context}>
      <div id="note-source" className="editor-host" ref={host}
        style={{ display: reading || (mode==="split" && !splitPct) ? "none" : undefined,
          flex: mode==="split" ? `${splitPct} 1 0px` : undefined }} />
      {mode === "split" && <div className="editor-divider" role="separator" tabIndex={0}
        aria-label={en?"Source width":"源码区宽度"} aria-controls="note-source" aria-orientation="vertical"
        aria-valuemin={0} aria-valuemax={80} aria-valuenow={splitPct}
        aria-valuetext={splitPct ? splitPct+"%" : en?"Collapsed":"已收起"}
        onDoubleClick={toggleSource}
        onPointerDown={e=>{
          if(e.button!==0)return;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={e=>{
          if(!e.currentTarget.hasPointerCapture(e.pointerId))return;
          const rect=e.currentTarget.parentElement!.getBoundingClientRect();
          const w=e.currentTarget.offsetWidth;
          resizeSource(100*(e.clientX-rect.left-w/2)/Math.max(1,rect.width-w));
        }}
        onKeyDown={e=>{
          if(e.key==="Enter"){if(!e.repeat)toggleSource();}
          else if(e.key==="Home")setSplitPct(0);
          else if(e.key==="End")resizeSource(80);
          else if(e.key==="ArrowLeft"){if(splitPct<=20)setSplitPct(0);else resizeSource(splitPct-5);}
          else if(e.key==="ArrowRight")resizeSource(splitPct+5);
          else return;
          e.preventDefault();e.stopPropagation();
        }} title={tr("拖动调整左右宽度")} />}
      {mode !== "source" && (
        <div className="preview-wrap" style={{flex: mode==="split" ? `${100-splitPct} 1 0px` : undefined}}>
          <div className="preview-host">
            <MarkdownPreview text={displayText(before)}/>
            {section && (mode==="notes"
              ? <Reading position={position} body={section.body} plain={false} lines={lines} seek={onSeek} en={en}/>
              : <TranscriptPreview position={position} body={section.body} lines={lines} seek={onSeek} en={en}/>)}
            {mode!=="verbatim" && addenda.length>0 && <details className="reading-addendum" open={mode==="notes"}>
              <summary>{en?"Highlights & actions":"要点与行动"}</summary>
              {addenda.map(a=><div key={a.start} className="extracted"><MarkdownPreview text={a.body}/></div>)}
            </details>}
            {mode!=="verbatim"&&generated.map(g=><section key={g.start} data-note-generated><h2>{en?"Generated notes":"智能笔记"}</h2><MarkdownPreview text={g.body}/></section>)}
            {mode!=="verbatim"&&summaries.map(g=><section key={g.start} data-note-summary><h2>{en?"Summary":"全文内容摘要"}</h2><MarkdownPreview text={g.body}/></section>)}
            {after && <MarkdownPreview text={displayText(after)}/>}
          </div>
        </div>
      )}
    </div>
    </div>
  );
}
