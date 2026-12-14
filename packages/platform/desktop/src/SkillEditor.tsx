import { useState } from "react";
import notes from "../../../../skills/better-notes/skill.yaml?raw";
import notesEn from "../../../../skills/better-notes/skill.en.yaml?raw";
import questions from "../../../../skills/socratic-question/skill.yaml?raw";
import questionsEn from "../../../../skills/socratic-question/skill.en.yaml?raw";
import checklist from "../../../../skills/yitang-checklist-notes/skill.yaml?raw";
import checklistEn from "../../../../skills/yitang-checklist-notes/skill.en.yaml?raw";

import legacy from "../../../../skills/yitang-checklist-notes/skill.v1.yaml?raw";
import legacyEn from "../../../../skills/yitang-checklist-notes/skill.v1.en.yaml?raw";

const templates = [
  ["better-notes", notes, notesEn],
  ["socratic-question", questions, questionsEn],
  ["yitang-checklist-notes", checklist, checklistEn],
  ["yitang-checklist-notes", legacy, legacyEn],
] as const;

type Props = {
  skill: { id: string } | null;
  value: string;
  onChange: (source: string) => void;
  en: boolean;
};

// Saved copies have source "user". Compare the actual draft, ignoring line endings only.
const normalize = (yaml: string) => yaml.replace(/\r\n/g, "\n").replace(/\n$/, "");

export function SkillEditor(props: Props) {
  return <Editor key={JSON.stringify([props.skill?.id, props.en])} {...props} />;
}

function Editor({ skill, value, onChange, en }: Props) {
  const [editing, setEditing] = useState(false);
  const translation = en ? templates.find(([id, source]) =>
    id === skill?.id && normalize(source) === normalize(value)
  )?.[2] : undefined;
  const preview = !!translation && !editing;
  const label = preview ? "English preview (read-only)" : en ? "Skill source" : "技能源码";

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, gap: 6 }}>
      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, fontSize: 12 }}>
        <strong>{preview ? label : en ? "Original YAML" : "原始配置"}</strong>
        {translation && (
          <button type="button" onClick={() => setEditing(!editing)}
            style={{ color: "var(--text)", background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 5, padding: "4px 8px" }}>
            {preview ? "Edit original" : "English preview"}
          </button>
        )}
        {preview && <span>Save keeps the original YAML.</span>}
      </div>
      <textarea key={preview ? "preview" : "source"} aria-label={label}
        style={{ flex: 1, minHeight: 0, resize: "none", padding: 10, font: "12px/1.6 var(--font-mono, monospace)",
          background: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 5 }}
        value={preview ? translation : value} readOnly={preview || !skill} spellCheck={false}
        onChange={preview || !skill ? undefined : (event) => onChange(event.currentTarget.value)} />
    </div>
  );
}
