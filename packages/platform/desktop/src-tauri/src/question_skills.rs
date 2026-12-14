use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{ErrorKind, Write},
    path::Path,
    sync::Mutex,
};
use tauri::AppHandle;

const DEFAULT: &str = "socratic";

const BUILTINS: [(&str, &str, &str); 4] = [
    (
        DEFAULT,
        "苏格拉底式提问",
        include_str!("../../../../../skills/socratic-question/prompts/socratic.md"),
    ),
    (
        "interview",
        "深度访谈",
        include_str!("../../../../../skills/socratic-question/prompts/interview.md"),
    ),
    (
        "decision",
        "决策澄清",
        include_str!("../../../../../skills/socratic-question/prompts/decision.md"),
    ),
    (
        "risk",
        "风险预判",
        include_str!("../../../../../skills/socratic-question/prompts/risk.md"),
    ),
];
#[derive(Serialize, Deserialize, Clone)]
struct Skill {
    id: String,
    name: String,
    prompt: String,
}
#[derive(Serialize, Deserialize)]
struct Store {
    active: String,
    custom: Vec<Skill>,
}
#[derive(Serialize)]
pub struct Catalog {
    active: String,
    builtins: Vec<Skill>,
    custom: Vec<Skill>,
}
fn builtin(id: &str) -> Option<Skill> {
    BUILTINS
        .iter()
        .find(|v| v.0 == id)
        .map(|&(_, name, p)| Skill {
            id: id.into(),
            name: name.into(),
            prompt: p.trim().to_owned(),
        })
}
fn valid(s: &str) -> bool {
    !s.trim().is_empty()
        && !s
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
}
impl Store {
    fn load(path: &Path) -> Result<Self, String> {
        match fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "Invalid skill data".into()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(Self {
                active: DEFAULT.into(),
                custom: vec![],
            }),
            Err(e) => Err(e.to_string()),
        }
    }
    fn write(&self, path: &Path) -> std::io::Result<()> {
        let dir = path.parent().unwrap();
        fs::create_dir_all(dir)?;
        let mut file = tempfile::NamedTempFile::new_in(dir)?;
        file.write_all(&serde_json::to_vec(self)?)?;
        file.as_file().sync_all()?;
        file.persist(path).map_err(|e| e.error)?;
        Ok(())
    }
    fn current(&self) -> Result<(String, String), String> {
        let s = builtin(&self.active)
            .or_else(|| self.custom.iter().find(|s| s.id == self.active).cloned())
            .ok_or("Unknown skill")?;
        Ok((s.id, s.prompt))
    }
    fn save(&mut self, id: Option<String>, name: String, prompt: String) -> Result<(), String> {
        if !valid(&name)
            || name.chars().any(char::is_control)
            || name.chars().count() > 80
            || !valid(&prompt)
            || prompt.len() > 65536
        {
            return Err("Invalid skill text".into());
        }
        let name = name.trim().to_string();
        let prompt = prompt.trim().to_string();
        if let Some(id) = id {
            let s = self
                .custom
                .iter_mut()
                .find(|s| s.id == id)
                .ok_or("Unknown custom skill")?;
            s.name = name;
            s.prompt = prompt;
            self.active = id;
        } else {
            self.active = uuid::Uuid::new_v4().to_string();
            self.custom.push(Skill {
                id: self.active.clone(),
                name,
                prompt,
            });
        }
        Ok(())
    }
    fn delete(&mut self, id: String) -> Result<(), String> {
        let i = self
            .custom
            .iter()
            .position(|s| s.id == id)
            .ok_or("Unknown custom skill")?;
        self.custom.remove(i);
        if self.active == id {
            self.active = DEFAULT.into()
        }
        Ok(())
    }
}
fn access(
    app: &AppHandle,
    change: Option<impl FnOnce(&mut Store) -> Result<(), String>>,
) -> Result<Store, String> {
    static LOCK: Mutex<()> = Mutex::new(());
    let _guard = LOCK.lock().map_err(|_| "Skill storage unavailable")?;
    let path = crate::ai::root(app)?.join("question-skills.json");
    let mut store = Store::load(&path)?;
    if let Some(change) = change {
        change(&mut store)?;
        store.current()?;
        store.write(&path).map_err(|e| e.to_string())?;
    }
    Ok(store)
}
fn read(app: &AppHandle) -> Result<Store, String> {
    access(app, None::<fn(&mut Store) -> Result<(), String>>)
}
pub fn selected(app: &tauri::AppHandle) -> Result<(String, String), String> {
    let (id, prompt) = read(app)?.current()?;
    if BUILTINS.iter().any(|v| v.0 == id) {
        return Ok((id, prompt));
    }
    Ok((id,format!("以下为用户关注方向。用如何、哪项、什么等开放式问句追问一个具体缺口。不要使用是否连问。不要预设已有对照组、负责人或结论。\n{prompt}")))
}
impl From<Store> for Catalog {
    fn from(s: Store) -> Self {
        Self {
            active: s.active,
            builtins: BUILTINS.iter().filter_map(|v| builtin(v.0)).collect(),
            custom: s.custom,
        }
    }
}
#[tauri::command]
pub fn question_skill_list(app: AppHandle) -> Result<Catalog, String> {
    read(&app).map(Into::into)
}
#[tauri::command]
pub fn question_skill_select(app: AppHandle, id: String) -> Result<Catalog, String> {
    access(
        &app,
        Some(move |s: &mut Store| {
            s.active = id;
            Ok(())
        }),
    )
    .map(Into::into)
}
#[tauri::command]
pub fn question_skill_save(
    app: AppHandle,
    id: Option<String>,
    name: String,
    prompt: String,
) -> Result<Catalog, String> {
    access(&app, Some(move |s: &mut Store| s.save(id, name, prompt))).map(Into::into)
}
#[tauri::command]
pub fn question_skill_delete(app: AppHandle, id: String) -> Result<Catalog, String> {
    access(&app, Some(move |s: &mut Store| s.delete(id))).map(Into::into)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lifecycle() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("skills.json");
        let mut s = Store::load(&path).unwrap();
        assert_eq!(s.current().unwrap().0, DEFAULT);
        for (id, _, p) in BUILTINS {
            s.active = id.into();
            assert_eq!(s.current().unwrap().1, p.trim());
            assert!(s.delete(id.into()).is_err());
            assert!(s.save(Some(id.into()), "n".into(), "p".into()).is_err());
        }
        s.save(None, "test".into(), "first".into()).unwrap();
        let id = s.active.clone();
        s.write(&path).unwrap();
        let mut s = Store::load(&path).unwrap();
        s.save(Some(id.clone()), "edit".into(), "second".into())
            .unwrap();
        s.write(&path).unwrap();
        assert_eq!(
            Store::load(&path).unwrap().current().unwrap(),
            (id.clone(), "second".into())
        );
        s.delete(id).unwrap();
        assert_eq!(s.current().unwrap().0, DEFAULT);
        assert!(s.custom.is_empty());
    }
    #[test]
    fn rejects_invalid() {
        let mut s = Store {
            active: "unknown".into(),
            custom: vec![],
        };
        assert!(s.current().is_err());
        for p in [" ".into(), "x\0y".into(), "x".repeat(65537)] {
            assert!(s.save(None, "n".into(), p).is_err())
        }
        assert!(s.custom.is_empty());
    }
}
