//! Skill 管理（PRD §03.3 / Q6 反馈）：列出/查看/编辑/导入内置 Skill。
//! 内置副本随包；用户改/导入写入可写目录（app data/skills），优先级高于内置。

use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillInfo {
    pub id: String,
    pub name: String,
    pub version: String,
    pub format: String,
    pub content: String,
    pub source: String, // builtin | user
}

fn user_skills_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let d = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "无法访问数据目录".to_string())?
        .join("skills");
    fs::create_dir_all(&d).map_err(|_| "无法创建技能目录".to_string())?;
    Ok(d)
}

/// 内置技能目录：resource_dir/skills（打包）或源码 skills/（dev）。
fn builtin_dir(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(res) = app.path().resource_dir() {
        let p = res.join("skills");
        if p.is_dir() {
            return Some(p);
        }
    }
    // dev 回退：CARGO_MANIFEST_DIR/../../../../skills
    let dev = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../skills");
    if dev.is_dir() {
        return Some(dev);
    }
    None
}

fn read_skill(dir: &Path, source: &str) -> Option<SkillInfo> {
    let yaml = fs::read_to_string(dir.join("skill.yaml")).ok()?;
    let mut id = dir.file_name()?.to_string_lossy().to_string();
    let mut name = id.clone();
    let mut version = "1.0.0".into();
    let mut format = "markdown".into();
    for line in yaml.lines() {
        let t = line.trim();
        if let Some(v) = t.strip_prefix("id:") {
            id = v.trim().to_string();
        } else if let Some(v) = t.strip_prefix("name:") {
            name = v.trim().to_string();
        } else if let Some(v) = t.strip_prefix("version:") {
            version = v.trim().to_string();
        } else if let Some(v) = t.strip_prefix("format:") {
            format = v.trim().to_string();
        }
    }
    Some(SkillInfo {
        id,
        name,
        version,
        format,
        content: yaml,
        source: source.into(),
    })
}

#[tauri::command]
pub fn skill_list(app: AppHandle) -> Result<Vec<SkillInfo>, String> {
    let mut map: std::collections::BTreeMap<String, SkillInfo> = Default::default();
    if let Some(b) = builtin_dir(&app) {
        if let Ok(rd) = fs::read_dir(&b) {
            for e in rd.flatten() {
                if e.path().is_dir() {
                    if let Some(s) = read_skill(&e.path(), "builtin") {
                        map.insert(s.id.clone(), s);
                    }
                }
            }
        }
    }
    let ud = user_skills_dir(&app)?;
    if let Ok(rd) = fs::read_dir(&ud) {
        for e in rd.flatten() {
            if e.path().is_dir() {
                if let Some(s) = read_skill(&e.path(), "user") {
                    map.insert(s.id.clone(), s);
                } // user 覆盖 builtin
            }
        }
    }
    Ok(map.into_values().collect())
}

#[tauri::command]
pub fn skill_read(app: AppHandle, id: String) -> Result<SkillInfo, String> {
    skill_list(app)?
        .into_iter()
        .find(|s| s.id == id)
        .ok_or_else(|| "技能不存在".to_string())
}

/// 保存编辑内容到用户技能目录（覆盖内置则写入同名用户副本）。
#[tauri::command]
pub fn skill_save(app: AppHandle, id: String, content: String) -> Result<(), String> {
    if id.contains('/') || id.contains("..") {
        return Err("非法 id".into());
    }
    let dir = user_skills_dir(&app)?.join(&id);
    fs::create_dir_all(dir.join("prompts")).map_err(|_| "无法创建技能目录".to_string())?;
    fs::write(dir.join("skill.yaml"), content).map_err(|_| "无法保存技能".to_string())?;
    Ok(())
}

/// 导入：从用户选择的目录复制（skill.yaml + prompts/*）到用户技能目录。
#[tauri::command]
pub fn skill_import(app: AppHandle, src_dir: String) -> Result<SkillInfo, String> {
    let src = PathBuf::from(&src_dir);
    if !src.join("skill.yaml").is_file() {
        return Err("所选目录缺少 skill.yaml".into());
    }
    let info = read_skill(&src, "user").ok_or("无法解析技能")?;
    let dst = user_skills_dir(&app)?.join(&info.id);
    fs::create_dir_all(dst.join("prompts")).map_err(|_| "无法创建目录".to_string())?;
    fs::copy(src.join("skill.yaml"), dst.join("skill.yaml")).map_err(|_| "复制失败".to_string())?;
    if let Ok(rd) = fs::read_dir(src.join("prompts")) {
        for e in rd.flatten() {
            if e.path().is_file() {
                let _ = fs::copy(e.path(), dst.join("prompts").join(e.file_name()));
            }
        }
    }
    Ok(info)
}
