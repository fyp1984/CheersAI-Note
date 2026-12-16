use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::{ErrorKind, Write},
    path::Path,
    sync::Mutex,
};
use tauri::AppHandle;

// The first entry for each task is its default.
const BUILTINS: &[(&str, &str, &str, &str)] = &[
    (
        "questions",
        "socratic",
        "苏格拉底式提问",
        include_str!("../../../../../skills/socratic-question/prompts/socratic.md"),
    ),
    (
        "questions",
        "interview",
        "深度访谈",
        include_str!("../../../../../skills/socratic-question/prompts/interview.md"),
    ),
    (
        "questions",
        "decision",
        "决策澄清",
        include_str!("../../../../../skills/socratic-question/prompts/decision.md"),
    ),
    (
        "questions",
        "risk",
        "风险预判",
        include_str!("../../../../../skills/socratic-question/prompts/risk.md"),
    ),
    (
        "checklist",
        "yitang-checklist-notes",
        "清单体笔记",
        include_str!("../../../../../skills/yitang-checklist-notes/prompts/extractive.md"),
    ),
    (
        "notes",
        "topic-notes",
        "主题笔记",
        include_str!("../../../../../skills/topic-notes/prompts/meeting.md"),
    ),
    (
        "summary",
        "summary",
        "全文摘要",
        crate::checklist_skill::SUMMARY,
    ),
];

#[derive(Clone, Serialize, Deserialize, PartialEq)]
struct Text {
    name: String,
    prompt: String,
}

#[derive(Serialize, Deserialize)]
struct Entry {
    id: String,
    #[serde(flatten)]
    text: Text,
}

#[derive(Default, Serialize, Deserialize)]
struct Task {
    active: String,
    // Only custom entries and explicit builtin edits are persisted.
    entries: Vec<Entry>,
}

type Store = BTreeMap<String, Task>;

#[derive(Deserialize)]
struct Legacy {
    active: String,
    custom: Vec<Entry>,
}

#[derive(Serialize)]
struct Skill {
    task: String,
    id: String,
    #[serde(flatten)]
    text: Text,
    builtin: bool,
    modified: bool,
}

#[derive(Serialize)]
pub struct Catalog {
    active: BTreeMap<String, String>,
    skills: Vec<Skill>,
}

fn builtin(task: &str, id: &str) -> Option<Text> {
    BUILTINS
        .iter()
        .find(|v| v.0 == task && v.1 == id)
        .map(|&(_, _, name, prompt)| Text {
            name: name.into(),
            prompt: prompt.trim().into(),
        })
}

impl Task {
    fn resolve(&self, task: &str, id: &str) -> Option<Text> {
        self.entries
            .iter()
            .find(|e| e.id == id)
            .map(|e| e.text.clone())
            .or_else(|| builtin(task, id))
    }

    fn change(
        &mut self,
        task: &str,
        action: &str,
        id: Option<String>,
        name: Option<String>,
        prompt: Option<String>,
    ) -> Result<(), String> {
        let default = BUILTINS
            .iter()
            .find(|v| v.0 == task)
            .ok_or("Unknown task")?
            .1;
        let id = match id {
            Some(id) if self.resolve(task, &id).is_some() => id,
            None if action == "save" => uuid::Uuid::new_v4().to_string(),
            _ => return Err("Unknown skill".into()),
        };
        let original = builtin(task, &id);
        match action {
            "select" => self.active = id,
            "save" => {
                let name = name.ok_or("Missing name")?;
                let prompt = prompt.ok_or("Missing prompt")?;
                if name.trim().is_empty()
                    || name.chars().any(char::is_control)
                    || name.chars().count() > 80
                    || prompt.trim().is_empty()
                    || prompt.len() > 65536
                    || prompt
                        .chars()
                        .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
                {
                    return Err("Invalid skill text".into());
                }
                let text = Text {
                    name: name.trim().into(),
                    prompt: prompt.trim().into(),
                };
                if original.as_ref() == Some(&text) {
                    self.entries.retain(|e| e.id != id);
                } else if let Some(entry) = self.entries.iter_mut().find(|e| e.id == id) {
                    entry.text = text;
                } else {
                    self.entries.push(Entry {
                        id: id.clone(),
                        text,
                    });
                }
                self.active = id;
            }
            "reset" if original.is_some() => self.entries.retain(|e| e.id != id),
            "delete" if original.is_none() => {
                self.entries.retain(|e| e.id != id);
                if self.active == id {
                    self.active = default.into();
                }
            }
            _ => return Err("Unsupported skill action".into()),
        }
        Ok(())
    }
}

fn catalog(store: Store) -> Catalog {
    let mut skills = Vec::new();
    let mut active = BTreeMap::new();
    for (task, state) in store {
        for &(_, id, name, prompt) in BUILTINS.iter().filter(|v| v.0 == task) {
            let text = state.resolve(&task, id).expect("registered builtin");
            skills.push(Skill {
                task: task.clone(),
                id: id.into(),
                modified: text.name != name || text.prompt != prompt.trim(),
                text,
                builtin: true,
            });
        }
        for entry in state.entries {
            if builtin(&task, &entry.id).is_none() {
                skills.push(Skill {
                    task: task.clone(),
                    id: entry.id,
                    text: entry.text,
                    builtin: false,
                    modified: false,
                });
            }
        }
        active.insert(task, state.active);
    }
    Catalog { active, skills }
}

fn read<T: serde::de::DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|_| "Invalid skill data".into()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn write(dir: &Path, store: &Store) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    file.write_all(&serde_json::to_vec(store)?)?;
    file.as_file().sync_all()?;
    file.persist(dir.join("agent-skills.json"))
        .map_err(|e| e.error)?;
    Ok(())
}

fn access(
    dir: &Path,
    change: Option<impl FnOnce(&mut Store) -> Result<(), String>>,
) -> Result<Store, String> {
    static LOCK: Mutex<()> = Mutex::new(());
    let _guard = LOCK.lock().map_err(|_| "Skill storage unavailable")?;
    let mut dirty = change.is_some();
    let mut store = match read::<Store>(&dir.join("agent-skills.json"))? {
        Some(store) => store,
        None => {
            let mut store = Store::new();
            if let Some(old) = read::<Legacy>(&dir.join("question-skills.json"))? {
                store.insert(
                    "questions".into(),
                    Task {
                        active: old.active,
                        entries: old.custom,
                    },
                );
                dirty = true;
            }
            store
        }
    };
    // Older releases used the archive skill ID for topic extraction.
    if let Some(notes) = store.get_mut("notes") {
        if notes.active == "better-notes" {
            notes.active = "topic-notes".into();
        }
        for entry in &mut notes.entries {
            if entry.id == "better-notes" {
                entry.id = "topic-notes".into();
                if entry.text.name == "Better Notes" {
                    entry.text.name = "主题笔记".into();
                }
            }
        }
    }
    for &(task, id, _, _) in BUILTINS {
        let state = store.entry(task.into()).or_default();
        if state.active.is_empty() {
            state.active = id.into();
        }
    }
    if let Some(change) = change {
        change(&mut store)?;
    }
    if dirty {
        write(dir, &store).map_err(|e| e.to_string())?;
    }
    Ok(store)
}

fn load(dir: &Path) -> Result<Store, String> {
    access(dir, None::<fn(&mut Store) -> Result<(), String>>)
}

fn current(store: &Store, task: &str) -> Result<(String, String), String> {
    let state = store.get(task).ok_or("Unknown task")?;
    let id = &state.active;
    let mut prompt = state.resolve(task, id).ok_or("Unknown skill")?.prompt;
    if prompt.trim().is_empty() {
        return Err("Empty skill".into());
    }
    if task == "questions" && builtin(task, id).is_none() {
        prompt=format!("以下为用户关注方向。用如何、哪项、什么等开放式问句追问一个具体缺口。不要使用是否连问。不要预设已有对照组、负责人或结论。\n{prompt}");
    }
    Ok((id.clone(), prompt))
}

pub fn selected(dir: &Path, task: &str) -> Result<(String, String), String> {
    current(&load(dir)?, task)
}

#[tauri::command]
pub fn agent_skills(
    app: AppHandle,
    action: String,
    task: Option<String>,
    id: Option<String>,
    name: Option<String>,
    prompt: Option<String>,
) -> Result<Catalog, String> {
    let dir = crate::ai::root(&app)?;
    if action == "list" {
        return load(&dir).map(catalog);
    }
    let task = task.ok_or("Missing task")?;
    access(
        &dir,
        Some(move |store: &mut Store| {
            store
                .get_mut(&task)
                .ok_or("Unknown task")?
                .change(&task, &action, id, name, prompt)
        }),
    )
    .map(catalog)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrate_topic_edits_without_rewriting_on_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("agent-skills.json");
        let raw = r#"{"notes":{"active":"better-notes","entries":[{"id":"better-notes","name":"自定义","prompt":"保留原话"}]}}"#;
        fs::write(&path, raw).unwrap();
        let store = load(dir.path()).unwrap();
        assert_eq!(
            current(&store, "notes").unwrap(),
            ("topic-notes".into(), "保留原话".into())
        );
        assert_eq!(store["notes"].entries[0].text.name, "自定义");
        assert_eq!(fs::read_to_string(path).unwrap(), raw);
        assert!(builtin("notes", "better-notes").is_none());
    }

    #[test]
    fn independent_tasks_and_catalog() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = load(dir.path()).unwrap();
        let mut ids = Vec::new();
        for task in ["questions", "checklist", "notes", "summary"] {
            let state = store.get_mut(task).unwrap();
            let default = state.active.clone();
            state
                .change(
                    task,
                    "save",
                    None,
                    Some(task.into()),
                    Some("echo hello".into()),
                )
                .unwrap();
            ids.push((task, default, state.active.clone()));
        }
        write(dir.path(), &store).unwrap();
        let mut store = load(dir.path()).unwrap();
        for (task, default, id) in ids {
            let (selected, prompt) = current(&store, task).unwrap();
            assert_eq!(selected, id);
            assert!(prompt.ends_with("echo hello"));
            let state = store.get_mut(task).unwrap();
            assert!(state
                .change(task, "reset", Some(id.clone()), None, None)
                .is_err());
            state
                .change(
                    task,
                    "save",
                    Some(id.clone()),
                    Some("updated".into()),
                    Some("new".into()),
                )
                .unwrap();
            assert_eq!(state.resolve(task, &id).unwrap().prompt, "new");
            state.change(task, "delete", Some(id), None, None).unwrap();
            assert_eq!(state.active, default);
        }
        let json = serde_json::to_value(catalog(store)).unwrap();
        assert_eq!(
            json["active"],
            serde_json::json!({"questions":"socratic","notes":"topic-notes","checklist":"yitang-checklist-notes","summary":"summary"})
        );
        assert_eq!(json["skills"].as_array().unwrap().len(), 7);
        for s in json["skills"].as_array().unwrap() {
            assert_eq!(s.as_object().unwrap().len(), 6);
            assert!(s["prompt"].as_str().unwrap().len() > 50);
        }
    }

    #[test]
    fn builtin_edits_and_reset() {
        let dir = tempfile::tempdir().unwrap();
        for &(task, id, name, prompt) in BUILTINS {
            let store = access(
                dir.path(),
                Some(|store: &mut Store| {
                    store.get_mut(task).unwrap().change(
                        task,
                        "save",
                        Some(id.into()),
                        Some("edited".into()),
                        Some("custom".into()),
                    )
                }),
            )
            .unwrap();
            assert!(catalog(store)
                .skills
                .iter()
                .any(|s| s.id == id && s.modified && s.builtin));
            let mut store = load(dir.path()).unwrap();
            assert_eq!(current(&store, task).unwrap().1, "custom");
            let state = store.get_mut(task).unwrap();
            assert!(state
                .change(task, "delete", Some(id.into()), None, None)
                .is_err());
            state
                .change(task, "reset", Some(id.into()), None, None)
                .unwrap();
            assert_eq!(state.resolve(task, id).unwrap().name, name);
            assert_eq!(current(&store, task).unwrap().1, prompt.trim());
            write(dir.path(), &store).unwrap();
        }
    }

    #[test]
    fn migrate_once() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = dir.path().join("question-skills.json");
        let raw = r#"{"active":"old","custom":[{"id":"old","name":"旧","prompt":"关注成本"}]}"#;
        fs::write(&legacy, raw).unwrap();
        let mut store = load(dir.path()).unwrap();
        assert_eq!(fs::read_to_string(legacy).unwrap(), raw);
        let (id, prompt) = current(&store, "questions").unwrap();
        assert_eq!(id, "old");
        assert!(prompt.ends_with("关注成本"));
        let q = store.get_mut("questions").unwrap();
        assert!(q
            .change("questions", "select", Some("summary".into()), None, None)
            .is_err());
        q.change("questions", "select", Some("interview".into()), None, None)
            .unwrap();
        q.change("questions", "delete", Some(id), None, None)
            .unwrap();
        write(dir.path(), &store).unwrap();
        let store = load(dir.path()).unwrap();
        assert_eq!(store["questions"].active, "interview");
        assert!(store["questions"].entries.is_empty());
    }

    #[test]
    fn invalid_input_and_corrupt_storage() {
        let dir = tempfile::tempdir().unwrap();
        for p in [" ".into(), "x\0y".into(), "x".repeat(65537)] {
            assert!(Task::default()
                .change("notes", "save", None, Some("n".into()), Some(p))
                .is_err());
        }
        let path = dir.path().join("agent-skills.json");
        fs::write(&path, r#"{"summary":{"active":"missing","entries":[]}}"#).unwrap();
        assert!(selected(dir.path(), "summary").is_err());
        assert!(selected(dir.path(), "notes").is_ok());
        fs::write(&path, "{").unwrap();
        assert!(load(dir.path()).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "{");
    }
}
