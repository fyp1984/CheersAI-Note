// Encrypted application data. Never insert source paths or pasted text in Markdown.
use crate::privacy::PrivacyState;
use cheersai_note_core::kernel_zero::CryptoVault;
use serde_json::Value;
use std::{
    hash::{DefaultHasher, Hash, Hasher},
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager, State};

fn scope(note: Option<String>) -> Result<String, String> {
    match note {
        None => Ok("libraries-v1".into()),
        Some(name) => {
            let path = Path::new(&name);
            if !path.is_absolute() || !path.is_file() {
                return Err("Open a saved note first.".into());
            }
            let path = path.canonicalize().map_err(|_| "Note unavailable")?;
            // macOS birth time survives ordinary saves. A replacement file with
            // the same name must not inherit another meeting's reference set.
            let birth = path
                .metadata()
                .ok()
                .and_then(|m| m.created().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|t| t.as_nanos())
                .unwrap_or_default();
            Ok(format!("note-v1:{}:{birth}", path.to_string_lossy()))
        }
    }
}
fn location(dir: &Path, key: &str) -> PathBuf {
    let mut h = DefaultHasher::new();
    key.hash(&mut h);
    dir.join("references-v1")
        .join(format!("{:016x}.cn01", h.finish()))
}
fn read(dir: &Path, key: &str, vault: &CryptoVault) -> Result<Option<Value>, String> {
    let file = location(dir, key);
    if !file
        .try_exists()
        .map_err(|_| "Cannot access reference settings")?
    {
        return Ok(None);
    }
    let bytes = vault
        .read(&file, key.as_bytes())
        .map_err(|_| "Cannot decrypt reference settings")?;
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|_| "Invalid reference settings".into())
}
fn write(dir: &Path, key: &str, vault: &CryptoVault, value: &Value) -> Result<(), String> {
    let data = zeroize::Zeroizing::new(
        serde_json::to_vec(value).map_err(|_| "Invalid reference settings")?,
    );
    if data.len() > 512 * 1024 {
        return Err("Reference data too large".into());
    }
    vault
        .save(&location(dir, key), key.as_bytes(), &data)
        .map_err(|_| "Cannot save reference settings".into())
}
fn storage_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Cannot access reference settings")?;
    #[cfg(feature = "replay-uat")]
    let dir = if crate::replay_uat::enabled() {
        crate::replay_uat::root().to_owned()
    } else {
        dir
    };
    Ok(dir)
}

// Moving a note changes its authenticated scope (canonical path + birth time).
// Prepare all ciphertexts before moving any visible file. Roll back newly
// created targets on failure. Never reuse or overwrite an existing scope.
pub(crate) static MOVES: std::sync::Mutex<()> = std::sync::Mutex::new(());
#[derive(Default)]
pub(crate) struct ReferenceMove {
    paths: Vec<(PathBuf, PathBuf)>,
}
impl ReferenceMove {
    pub(crate) fn commit(mut self) {
        for (src, _) in self.paths.drain(..) {
            let _ = std::fs::remove_file(src);
        }
    }
}
impl Drop for ReferenceMove {
    fn drop(&mut self) {
        for (_, dst) in &self.paths {
            let _ = std::fs::remove_file(dst);
        }
    }
}
fn paths_to_move(
    dir: &Path,
    src: &Path,
    dst: &Path,
    entries: &mut Vec<(String, String)>,
) -> Result<(), String> {
    if src.is_symlink() {
        return Ok(());
    }
    if src.is_dir() {
        for entry in std::fs::read_dir(src).map_err(|_| "无法读取目录")? {
            let entry = entry.map_err(|_| "无法读取目录")?;
            let name = entry.file_name();
            if name.to_string_lossy().starts_with('.') || name == "assets" {
                continue;
            }
            paths_to_move(dir, &entry.path(), &dst.join(&name), entries)?;
        }
    } else if src
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
    {
        let key = scope(Some(src.to_string_lossy().into_owned()))?;
        if location(dir, &key)
            .try_exists()
            .map_err(|_| "无法读取关联资料")?
        {
            let (_, birth) = key.rsplit_once(':').ok_or("无效资料标识")?;
            let new_key = format!("note-v1:{}:{birth}", dst.to_string_lossy());
            entries.push((key, new_key));
        }
    }
    Ok(())
}
fn rebind(
    dir: &Path,
    entries: Vec<(String, String)>,
    vault: &CryptoVault,
) -> Result<ReferenceMove, String> {
    let mut plan = ReferenceMove::default();
    for (old, new) in entries {
        let dest = location(dir, &new);
        if dest.try_exists().map_err(|_| "无法读取关联资料")? {
            return Err("目标已存在关联资料".into());
        }
        let data = read(dir, &old, vault)?.ok_or("无法读取关联资料")?;
        write(dir, &new, vault, &data)?;
        plan.paths.push((location(dir, &old), dest));
    }
    Ok(plan)
}
pub(crate) fn prepare_move(
    app: &AppHandle,
    src: &Path,
    dst: &Path,
) -> Result<ReferenceMove, String> {
    let dir = storage_dir(app)?;
    if !dir
        .join("references-v1")
        .try_exists()
        .map_err(|_| "无法读取关联资料")?
    {
        return Ok(ReferenceMove::default());
    }
    let abs = dst
        .parent()
        .ok_or("无效文件名")?
        .canonicalize()
        .map_err(|_| "目标目录不存在")?
        .join(dst.file_name().ok_or("无效文件名")?);
    let mut entries = vec![];
    paths_to_move(&dir, src, &abs, &mut entries)?;
    if entries.is_empty() {
        return Ok(ReferenceMove::default());
    }
    let state = app.state::<PrivacyState>();
    crate::privacy::set_storage_lock(app.clone(), state.clone(), false)?;
    let guard = state.0.lock().map_err(|_| "Storage locked")?;
    rebind(&dir, entries, guard.as_ref().ok_or("Storage locked")?)
}

#[tauri::command]
pub fn reference_config(
    app: AppHandle,
    privacy: State<'_, PrivacyState>,
    note: Option<String>,
    value: Option<Value>,
) -> Result<Option<Value>, String> {
    let _lock = MOVES.lock().map_err(|_| "Storage locked")?;
    let dir = storage_dir(&app)?;
    let key = scope(note)?;
    if value.is_none()
        && !location(&dir, &key)
            .try_exists()
            .map_err(|_| "Cannot access reference settings")?
    {
        return Ok(None);
    }
    let guard = privacy.0.lock().map_err(|_| "Storage locked")?;
    let vault = guard.as_ref().ok_or("Storage locked")?;
    if let Some(v) = value {
        write(&dir, &key, vault, &v)?;
        return Ok(Some(v));
    }
    read(&dir, &key, vault)
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[test]
    fn replacement_note_cannot_inherit_context() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("meeting.md");
        let resolve = || scope(Some(path.to_string_lossy().into_owned())).unwrap();
        fs::write(&path, "one").unwrap();
        let old = resolve();
        fs::write(&path, "edited").unwrap();
        assert_eq!(old, resolve());
        if path.metadata().unwrap().created().is_ok() {
            std::thread::sleep(std::time::Duration::from_millis(20));
            fs::rename(&path, temp.path().join("prior.md")).unwrap();
            fs::write(&path, "new meeting").unwrap();
            assert_ne!(old, resolve());
        }
    }

    #[test]
    fn tree_move_rebinds_nested_encrypted_references_and_rolls_back() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let from = dir.join("before");
        let to = dir.canonicalize().unwrap().join("after");
        fs::create_dir(&from).unwrap();
        let note = from.join("会议.md");
        fs::write(&note, "sample").unwrap();
        let key = scope(Some(note.to_string_lossy().to_string())).unwrap();
        let data = serde_json::json!({"background":"private"});
        let vault = CryptoVault::unlock(CryptoVault::generate_key());
        write(dir, &key, &vault, &data).unwrap();
        let mut entries = vec![];
        paths_to_move(dir, &from, &to, &mut entries).unwrap();
        assert_eq!(entries.len(), 1);
        let new_key = entries[0].1.clone();
        drop(rebind(dir, entries.clone(), &vault).unwrap());
        assert!(read(dir, &new_key, &vault).unwrap().is_none());
        assert_eq!(read(dir, &key, &vault).unwrap(), Some(data.clone()));
        let plan = rebind(dir, entries, &vault).unwrap();
        fs::rename(&from, &to).unwrap();
        plan.commit();
        assert_eq!(
            new_key,
            scope(Some(to.join("会议.md").to_string_lossy().to_string())).unwrap()
        );
        assert_eq!(read(dir, &new_key, &vault).unwrap(), Some(data));
        assert!(read(dir, &key, &vault).unwrap().is_none());
    }
    #[test]
    fn reference_scope_and_encryption() {
        let d = tempfile::tempdir().unwrap();
        let key = CryptoVault::generate_key();
        let a = CryptoVault::unlock(key.clone());
        let s = serde_json::json!({"background":"private-brief-193"});
        write(d.path(), "one", &a, &s).unwrap();
        let b = CryptoVault::unlock(key);
        assert_eq!(read(d.path(), "one", &b).unwrap(), Some(s));
        assert!(read(d.path(), "two", &b).unwrap().is_none());
        let raw = fs::read(location(d.path(), "one")).unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains("private-brief-193"));
        fs::write(location(d.path(), "two"), raw).unwrap();
        assert!(read(d.path(), "two", &b).is_err());
    }
}
