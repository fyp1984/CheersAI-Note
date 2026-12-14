import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

type Skill = { id: string; name: string; prompt: string };
type Catalog = { active: string; builtins: Skill[]; custom: Skill[] };
const titles: Record<string, string> = {
  socratic: "Socratic questioning", interview: "In-depth interview",
  decision: "Decision making", risk: "Risk assessment",
};
const previews:Record<string,string>={
 socratic:"Find the weakest assumption. Ask for a concrete example, evidence that rules out an alternative explanation, or a counterexample that would change the decision.",
 interview:"Revisit the most recent real incident. Ask about a missing step, obstacle or trade-off. Avoid hypothetical buying intent and leading questions.",
 decision:"Identify the decision and constraints. Ask which metric takes priority, what cost is acceptable, or what evidence would reverse the choice.",
 risk:"Work backward from a possible failure. Ask about an early warning signal, the intervention threshold or a rollback plan. Do not invent numbers."
};
const limit = 65536;
const accepts = ".txt,.md,.markdown,.yaml,.yml";
const control = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;
const field = {
  background: "var(--bg)", color: "var(--text)", padding: 8, minWidth: 0,
  border: "1px solid var(--border)", borderRadius: 6, font: "inherit",
};

export function QuestionSkills({ en }: { en: boolean }) {
  const t = (zh: string, english: string) => en ? english : zh;
  const [data, setData] = useState<Catalog>();
  const [draft, edit] = useState<Skill>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  async function run(action: string, args?: Record<string, unknown>) {
    setBusy(true);
    setError("");
    try {
      setData(await invoke<Catalog>("question_skill_" + action, args));
      edit(undefined);
      setConfirm(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    let live = true;
    invoke<Catalog>("question_skill_list").then(
      result => { if (live) setData(result); },
      e => { if (live) setError(String(e)); },
    );
    return () => { live = false; };
  }, []);

  async function importFile(file: File) {
    setBusy(true);
    setError("");
    try {
      if (file.size > limit || !/\.(txt|md|markdown|ya?ml)$/i.test(file.name)) throw Error();
      const prompt = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      if (!prompt.trim() || control.test(prompt)) throw Error();
      edit({ id: "", name: file.name.replace(/\.[^.]+$/, "").slice(0, 80), prompt });
    } catch {
      setError(t("请选择非空 UTF-8 文本（TXT、Markdown 或 YAML，最多 64 KiB）。",
        "Choose a nonempty UTF-8 TXT, Markdown or YAML file up to 64 KiB."));
    } finally {
      setBusy(false);
    }
  }

  const custom = data?.custom.find(s => s.id === data.active);
  const active = custom ?? data?.builtins.find(s => s.id === data.active);
  const invalid = draft && (!draft.name.trim() || !draft.prompt.trim() ||
    control.test(draft.name + draft.prompt) || new TextEncoder().encode(draft.prompt).length > limit);
  return <fieldset disabled={busy} style={{ display: "grid", gap: 8, minWidth: 0, margin: 0, padding: 0, border: 0 }}>
    <legend style={{ fontWeight: 600, marginBottom: 8 }}>{t("提问技能", "Question skills")}</legend>
    <small className="muted">{t("用于在线提问，含选用资料的提问。导入只读取文本，保存后随提问脱敏发送，请勿填写密钥。","Applies to online questions, including references. Only text is imported. Saved instructions are redacted and sent with questions. Do not include secrets.")}</small>
    {error && <div role="alert">{error}</div>}
    {!data && (error ? <button type="button" onClick={() => run("list")}>{t("重试","Retry")}</button>
      : <span>{t("加载中…","Loading…")}</span>)}
    {data && <>
      <select style={field} aria-label={t("当前技能","Active skill")} value={data.active}
        disabled={!!draft || confirm} onChange={e => run("select", { id: e.target.value })}>
        <optgroup label={t("内置","Built-in")}>
          {data.builtins.map(s => <option key={s.id} value={s.id}>{en ? titles[s.id] : s.name}</option>)}
        </optgroup>
        {!!data.custom.length && <optgroup label={t("自定义","Custom")}>
          {data.custom.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </optgroup>}
      </select>
      {draft && <input style={field} aria-label={t("技能名称","Skill name")} maxLength={80}
        placeholder={t("技能名称","Skill name")} value={draft.name}
        onChange={e => edit({ ...draft, name: e.target.value })} />}
      {en&&!custom&&!draft&&<small>English preview. Edit a copy to see the original Chinese instructions.</small>}
    <textarea style={{ ...field, resize: "vertical", lineHeight: 1.6 }} rows={6}
        aria-label={t("提问策略","Question prompt")} readOnly={!draft}
        value={draft?.prompt ?? (en&&!custom ? previews[data.active] : active?.prompt) ?? ""}
        onChange={e => draft && edit({ ...draft, prompt: e.target.value })} />
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        {draft ? <>
          <button type="button" disabled={invalid} onClick={() => run("save", { ...draft, id: draft.id || null })}>
            {t("保存并启用","Save and activate")}
          </button>
          {invalid && <small>{t("请填写名称和有效文本，最多 64 KiB。","Enter a name and valid text up to 64 KiB.")}</small>}
        </> : confirm ? <>
          <span>{t("删除当前技能并恢复苏格拉底式提问？","Delete this skill and restore Socratic questioning?")}</span>
          <button type="button" onClick={() => run("delete", { id: data.active })}>{t("确认删除","Confirm deletion")}</button>
        </> : <>
          <button type="button" onClick={() => edit({ id: "", name: "", prompt: "" })}>{t("新建","New")}</button>
          <input hidden type="file" ref={input} accept={accepts} onChange={e => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void importFile(file);
          }} />
          <button type="button" onClick={() => input.current?.click()}>{t("导入文本","Import text")}</button>
          {active && <button type="button" onClick={() => edit(custom ?? { ...active, id: "", name: active.name + t(" 副本"," copy") })}>
            {custom ? t("编辑","Edit") : t("复制并编辑","Edit a copy")}
          </button>}
          {custom && <button type="button" onClick={() => setConfirm(true)}>{t("删除","Delete")}</button>}
        </>}
        {(draft || confirm) && <button type="button" onClick={() => {
          edit(undefined); setConfirm(false); setError("");
        }}>{t("取消","Cancel")}</button>}
      </div>
    </>}
  </fieldset>;
}
