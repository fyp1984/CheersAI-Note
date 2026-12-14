import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import "./agent-skills.css";

const tasks = {
  questions: ["智能提问", "Questions"],
  checklist: ["清单体笔记", "Checklist"],
  notes: ["笔记生成", "Notes"],
  summary: ["全文摘要", "Summary"],
};
type Task = keyof typeof tasks;
type Draft = { id?: string; name: string; prompt: string };
type Skill = Draft & { task: Task; id: string; builtin: boolean; modified: boolean };
type Catalog = { active: Record<Task, string>; skills: Skill[] };
const englishNames:Record<string,string>={socratic:"Socratic questions",interview:"In-depth interview",risk:"Risk review",decision:"Decision criteria",summary:"Full summary","better-notes":"Better Notes","yitang-checklist-notes":"Checklist notes"};
const accepts = ".txt,.md,.markdown,.yaml,.yml";
const limit = 65536;

// Read a small subset of YAML as text. Never resolve tags, URLs or external paths.
function scalar(text: string, keys: string) {
  const lines = text.split("\n");
  const key = new RegExp("^("+keys+"):\\s*(.*)$", "i");
  const i = lines.findIndex(line => key.test(line));
  if (i < 0) return "";
  const value = lines[i].match(key)![2].trim();
  if (!/^[|>][+-]?(?:\s+#.*)?$/.test(value)) return value.replace(/^(['"])(.*)\1$/, "$2");
  const block = [];
  for (const line of lines.slice(i+1)) {
    if (/^\S/.test(line)) break;
    block.push(line);
  }
  const indent = block.find(line => line.trim())?.search(/\S/) ?? 0;
  return block.map(line => line.slice(indent)).join("\n").trim();
}

async function extract(files: File[], en: boolean): Promise<Draft> {
  const folder = !!files[0]?.webkitRelativePath;
  const path = (f: File) => f.webkitRelativePath.split("/").slice(1).join("/");
  const entries = files.filter(f => /\.(txt|md|markdown|ya?ml)$/i.test(f.name));
  const main = folder
    ? entries.find(f => /^skill\.md$/i.test(path(f))) ??
      entries.find(f => /^skill\.ya?ml$/i.test(path(f))) ??
      entries.find(f => /^(readme|prompt|instructions)\.(md|txt)$/i.test(path(f)))
    : entries[0];
  const parts = folder ? entries.filter(f => /^prompts\/[^/]+\.(md|markdown|txt)$/i.test(path(f)))
    .sort((a,b) => a.name.localeCompare(b.name)) : [];
  if (!main && !parts.length) throw Error(en ? "No skill text found" : "未找到技能说明或提示词文件");
  let size = 0;
  async function read(file: File) {
    size += file.size;
    if (size > limit) throw Error(en ? "Text exceeds 64 KB" : "导入文本不能超过 64 KB");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()).replace(/\r\n?/g,"\n");
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) throw Error(en ? "Invalid text" : "文件包含非文本内容");
    return text;
  }
  const text = main ? await read(main) : "";
  const front = text.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  const yaml = /\.ya?ml$/i.test(main?.name ?? "");
  const meta = front?.[1] ?? (yaml ? text : "");
  const name = scalar(meta,"name|title") || (folder ? files[0].webkitRelativePath.split("/")[0] : main!.name.replace(/\.[^.]+$/, ""));
  const body = front ? text.slice(front[0].length) : text;
  const prompt = yaml ? scalar(meta,"prompt|instructions|system_prompt|content") : body;
  const linked = parts.find(f => path(f) === prompt.trim());
  const chunks = [linked ? await read(linked) : prompt];
  for (const part of parts) {
    if (part !== linked) chunks.push(await read(part));
  }
  const result = chunks.filter(Boolean).join("\n\n").trim() || (yaml ? text.trim() : "");
  if (!result) throw Error(en ? "Empty prompt" : "提示词为空");
  return { name, prompt: result };
}

export function AgentSkills({ en }: { en: boolean }) {
  const t = (zh: string, english: string) => en ? english : zh;
  const [task, setTask] = useState<Task>("questions");
  const [data, setData] = useState<Catalog>();
  const [draft, edit] = useState<Draft>();
  const [pending, confirm] = useState<{ action: "delete" | "reset"; id: string }>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);

  async function perform(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await work(); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  function run(action: "list" | "select" | "save" | "delete" | "reset", args: Partial<Draft> = {}) {
    return perform(async () => {
      setData(await invoke<Catalog>("agent_skills", action === "list" ? { action } : { action, task, ...args }));
      edit(undefined);
      confirm(undefined);
    });
  }
  useEffect(() => { void run("list"); }, []);
  function load(input: HTMLInputElement) {
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (files.length) void perform(async () => edit(await extract(files, en)));
  }

  return <fieldset className="agent-skills" aria-busy={busy} disabled={busy}>
    <div className="as-tabs" role="group" aria-label={t("任务","Task")}>
      {(Object.keys(tasks) as Task[]).map(key =>
        <button type="button" key={key} disabled={!!draft} aria-pressed={task === key}
          onClick={() => { setTask(key); confirm(undefined); setError(""); }}>{tasks[key][+en]}</button>)}
    </div>
    {error && <div role="alert">{error} {!data && <button type="button" onClick={() => run("list")}>{t("重试","Retry")}</button>}</div>}
    {!data && busy && <span className="muted">{t("加载中…","Loading…")}</span>}
    {draft ? <div className="as-editor">
      <label>{t("技能名称","Skill name")}
        <input autoFocus value={draft.name} onChange={e => edit({...draft,name:e.target.value})} />
      </label>
      <label>{t("提示词","Prompt")}
        <textarea spellCheck={false} value={draft.prompt} onChange={e => edit({...draft,prompt:e.target.value})} />
      </label>
      <div className="as-actions">
        <button type="button" onClick={() => { edit(undefined); setError(""); }}>{t("取消","Cancel")}</button>
        <button type="button" className="as-primary" disabled={!draft.name.trim() || !draft.prompt.trim()}
          onClick={() => run("save",{...draft,name:draft.name.trim()})}>
          {draft.id ? t("保存并启用","Save and enable") : t("保存并启用","Save and enable")}
        </button>
      </div>
    </div> : data && <>
      {data.skills.filter(s => s.task === task).map(s => {
        const active = data.active[task] === s.id;
        return <div className="as-row" key={s.id} data-active={active}>
          <div className="as-name"><strong>{en&&s.builtin&&!s.modified?englishNames[s.id]??s.name:s.name}</strong>
            {active && <span>✓ {t("已启用","Enabled")}</span>}
            <small className="muted">{s.builtin ? s.modified ? t("内置 · 已修改","Built-in · Edited") : t("内置","Built-in") : t("自定义","Custom")}</small>
          </div>
          <div className="as-actions">
            {pending?.id === s.id ? <>
              <span>{pending.action === "delete" ? t("确认删除？","Delete skill?") : t("还原并丢弃修改？","Discard edits?")}</span>
              <button type="button" onClick={() => confirm(undefined)}>{t("取消","Cancel")}</button>
              <button type="button" onClick={() => run(pending.action,{id:s.id})}>{t("确认","Confirm")}</button>
            </> : <>
              {!active && <button type="button" onClick={() => run("select",{id:s.id})}>{t("启用","Enable")}</button>}
              <button type="button" onClick={() => { confirm(undefined); edit({id:s.id,name:s.name,prompt:s.prompt}); }}>{t("编辑","Edit")}</button>
              {(!s.builtin || s.modified) && <button type="button" onClick={() => confirm({id:s.id,action:s.builtin?"reset":"delete"})}>
                {s.builtin ? t("还原","Restore") : t("删除","Delete")}
              </button>}
            </>}
          </div>
        </div>;
      })}
      <div className="as-actions">
        <button type="button" onClick={() => file.current?.click()}>{t("导入文件","Import file")}</button>
        <button type="button" onClick={() => folder.current?.click()}>{t("导入技能文件夹","Import skill folder")}</button>
        <button type="button" className="as-primary" onClick={() => { confirm(undefined); edit({name:"",prompt:""}); }}>{t("新增技能","New skill")}</button>
        <input hidden type="file" ref={file} accept={accepts} onChange={e => load(e.currentTarget)} />
        <input hidden type="file" ref={folder} {...{webkitdirectory:""}} onChange={e => load(e.currentTarget)} />
      </div>
      <small className="muted">{t("支持 TXT、MD、YAML 或 Skill 文件夹。仅读取文本，不执行脚本。","TXT, MD, YAML or Skill folder. Only text is read. Scripts never run.")}</small>
    </>}
  </fieldset>;
}
