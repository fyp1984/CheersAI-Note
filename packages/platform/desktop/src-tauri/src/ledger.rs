//! Only metadata may cross IPC, including when reading legacy entries.
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};
#[derive(Serialize, Deserialize)]
pub struct Entry {
    timestamp: u64,
    #[serde(default)]
    request_id: String,
    caller: String,
    model: String,
    status: String,
    redacted: bool,
    #[serde(default)]
    cache_hit: bool,
    token_count: Option<u64>,
    prompt_tokens: Option<u64>,
    completion_tokens: Option<u64>,
    elapsed_ms: Option<u64>,
    skill: Option<String>,
    provider: Option<String>,
    outcome: Option<String>,
}
fn read(root: &Path) -> Result<Vec<Entry>, String> {
    let dir = root.join("audit");
    if !dir.try_exists().map_err(|e| e.to_string())? {
        return Ok(vec![]);
    }
    let mut rows = Vec::new();
    for file in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let file = file.map_err(|e| e.to_string())?;
        let path = file.path();
        if !file.file_type().is_ok_and(|v| v.is_file())
            || path.extension().is_none_or(|s| s != "json")
            || !file.metadata().is_ok_and(|m| m.len() <= 65536)
        {
            continue;
        }
        let Some(id) = path.file_stem().and_then(|n| n.to_str()) else {
            continue;
        };
        let Ok(bytes) = fs::read(&path) else { continue };
        if let Ok(mut entry) = serde_json::from_slice::<Entry>(&bytes) {
            entry.request_id = id.to_owned();
            if entry.timestamp <= 253402300799 {
                rows.push(entry)
            }
        }
    }
    rows.sort_unstable_by_key(|v| std::cmp::Reverse(v.timestamp));
    Ok(rows)
}
#[tauri::command]
pub async fn ai_ledger(app: tauri::AppHandle) -> Result<Vec<Entry>, String> {
    let root = crate::ai::root(&app)?;
    tauri::async_runtime::spawn_blocking(move || read(&root))
        .await
        .map_err(|_| "Audit task failed")?
}
#[test]
fn legacy_and_private_fields() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("audit");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("legacy.json"),r#"{"timestamp":42,"caller":"Summary","model":"test","status":"completed","redacted":true,"source_hash":"private","text":"private"}"#).unwrap();
    fs::write(dir.join("partial.json"), "{").unwrap();
    let rows = read(tmp.path()).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].request_id, "legacy");
    assert!(rows[0].elapsed_ms.is_none());
    assert!(!serde_json::to_string(&rows).unwrap().contains("private"));
}

pub(crate) fn finish(root: &Path, id: uuid::Uuid, accepted: Option<bool>) -> Result<(), String> {
    let dir = root.join("audit");
    let path = dir.join(format!("{id}.json"));
    let mut v: serde_json::Value =
        serde_json::from_slice(&fs::read(&path).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    v["outcome"] = serde_json::json!(match accepted {
        Some(true) => "accepted",
        Some(false) => "local_fallback",
        None => "rejected",
    });
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    serde_json::to_writer(&mut tmp, &v).map_err(|e| e.to_string())?;
    tmp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}
