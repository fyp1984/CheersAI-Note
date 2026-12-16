//! 文件树（PRD §02 / Q3 对标 Obsidian）：多级目录、新建、删除到废纸篓、重命名、
//! 复制路径、属性、文件夹展开。笔记为本地 .md，vault 根可配置。

use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TreeNode {
    pub name: String,
    /// vault 内相对路径（相对根）。
    pub rel: String,
    pub is_dir: bool,
    pub children: Vec<TreeNode>,
    pub modified_ms: u64,
    pub size: u64,
}

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map(|p| p.join("vault-path"))
        .map_err(|_| "无法定位应用数据目录".into())
}

fn vault(app: &AppHandle) -> Result<PathBuf, String> {
    #[cfg(feature = "replay-uat")]
    if super::replay_uat::enabled() {
        return Ok(super::replay_uat::root().to_owned());
    }
    if let Some(p) = configured_path(&config_path(app)?)? {
        if !p.is_dir() {
            return Err("笔记目录不可用，请连接磁盘或在设置 → 文件与链接重新选择目录".into());
        }
        return Ok(p);
    }
    app.path()
        .document_dir()
        .map(|p| p.join("CheersAI Note"))
        .map_err(|_| "无法定位文档目录，请在文件与链接中选择笔记目录".into())
}

fn configured_path(file: &Path) -> Result<Option<PathBuf>, String> {
    match fs::read_to_string(file) {
        Ok(v) if v.trim().is_empty() => Ok(None),
        Ok(v) if Path::new(v.trim()).is_absolute() => Ok(Some(PathBuf::from(v.trim()))),
        Ok(_) => Err("请重新选择绝对路径".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("无法读取目录配置，请检查应用数据权限".into()),
    }
}

fn writable(p: &Path) -> Result<(), String> {
    use std::io::Write;
    if !p.is_absolute() || !p.is_dir() {
        return Err(format!("请选择存在的完整文件夹路径：{}", p.display()));
    }
    fs::read_dir(p).map_err(|_| format!("请授予读取权限：{}", p.display()))?;
    let probe = p.join(format!(".note-check-{}", uuid::Uuid::new_v4()));
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
        .map_err(|_| format!("无法创建文件，请检查写入权限或更换目录：{}", p.display()))?;
    let result = f.write_all(b"ok").and_then(|_| f.sync_all());
    drop(f);
    let ok = result.is_ok() && fs::read(&probe).is_ok_and(|v| v == b"ok");
    fs::remove_file(&probe).map_err(|_| format!("请检查删除权限：{}", probe.display()))?;
    if !ok {
        return Err("目录读写测试失败，请检查磁盘空间和权限".into());
    }
    Ok(())
}

#[tauri::command]
pub fn check_storage(app: AppHandle) -> Result<[String; 2], String> {
    let root = ensure_vault(&app)?;
    writable(&root)?;
    let audio = audio_target_dir(&app)?;
    Ok([root.display().to_string(), audio.display().to_string()])
}

fn ensure_vault(app: &AppHandle) -> Result<PathBuf, String> {
    let v = vault(app)?;
    fs::create_dir_all(v.join("assets"))
        .map_err(|_| "无法创建笔记目录，请在设置 → 文件与链接选择可写文件夹".to_string())?;
    Ok(v)
}

fn safe_rel(input: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(input);
    if input.is_empty()
        || input.contains(['\\', '\0'])
        || input
            .split('/')
            .any(|c| c.is_empty() || c.starts_with('.') || c == "assets")
        || p.components()
            .any(|c| !matches!(c, std::path::Component::Normal(_)))
    {
        return Err("非法路径".into());
    }
    Ok(p)
}

fn mtime(p: &Path) -> u64 {
    fs::metadata(p)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn build_tree(root: &Path, dir: &Path, depth: usize) -> Vec<TreeNode> {
    if depth > 8 {
        return Vec::new();
    }
    let mut out = Vec::new();
    let Ok(rd) = fs::read_dir(dir) else {
        return out;
    };
    for entry in rd.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_symlink() || name.starts_with('.') || name == "assets" {
            continue;
        }
        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        if path.is_dir() {
            out.push(TreeNode {
                name,
                rel,
                is_dir: true,
                children: build_tree(root, &path, depth + 1),
                modified_ms: mtime(&path),
                size: 0,
            });
        } else if path.extension().and_then(|s| s.to_str()) == Some("md") {
            let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            out.push(TreeNode {
                name,
                rel,
                is_dir: false,
                children: Vec::new(),
                modified_ms: mtime(&path),
                size,
            });
        }
    }
    out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then(a.name.cmp(&b.name)));
    out
}

#[tauri::command]
pub fn vault_path(app: AppHandle) -> Result<String, String> {
    Ok(ensure_vault(&app)?.display().to_string())
}

/// 设置 vault 根（不自动迁移旧文件，仅切换后续读写位置）。
#[tauri::command]
pub fn vault_set(app: AppHandle, dir: String) -> Result<String, String> {
    let p = PathBuf::from(dir.trim());
    writable(&p)?;
    if configured_path(&audio_dir_file(&app)?)?.is_none() {
        let audio = p.join("assets/recordings");
        fs::create_dir_all(&audio).map_err(|_| "无法创建默认录音目录")?;
        writable(&audio)?;
    } else {
        fs::create_dir_all(p.join("assets")).map_err(|_| "无法创建 assets")?;
    }
    let cfg = config_path(&app)?;
    if let Some(parent) = cfg.parent() {
        fs::create_dir_all(parent).ok();
    }
    let tmp = cfg.with_extension(uuid::Uuid::new_v4().to_string());
    fs::write(&tmp, p.display().to_string())
        .and_then(|_| fs::rename(&tmp, &cfg))
        .map_err(|_| "无法保存笔记路径".to_string())?;
    Ok(p.display().to_string())
}

#[tauri::command]
pub fn note_tree(app: AppHandle) -> Result<Vec<TreeNode>, String> {
    let root = ensure_vault(&app)?;
    Ok(build_tree(&root, &root, 0))
}

#[tauri::command]
pub fn note_new(
    app: AppHandle,
    title: String,
    dir: Option<String>,
) -> Result<crate::notes_meta::NoteMeta, String> {
    let root = ensure_vault(&app)?;
    let folder = match dir {
        Some(d) if !d.trim().is_empty() => safe_rel(&d)?,
        _ => PathBuf::new(),
    };
    let base = if folder.as_os_str().is_empty() {
        root.clone()
    } else {
        tree_path(&root, folder.to_str().ok_or("非法路径")?)?
    };
    fs::create_dir_all(&base).map_err(|_| "无法创建目录".to_string())?;
    let date = crate::notes_meta::today();
    let filename = format!("{} {}.md", date, crate::notes_meta::safe_name(&title));
    let path = base.join(&filename);
    if path.exists() {
        return Err("同名笔记已存在".into());
    }
    let content = format!("---\ntype: meeting\ntitle: {title}\ndate: {date}\nredacted: false\n---\n\n# {title}\n\n## 原文转写\n\n## 清单体格式化\n\n## AI推荐提问\n\n## 全文内容摘要\n");
    if reject_occupied(&index_for(&path)).is_err()
        || reject_occupied(&index_for(&path).with_extension("replay.pending")).is_err()
    {
        return Err("同名笔记已存在".into());
    }
    new_bytes(&path, content.as_bytes())?;
    let rel = path
        .strip_prefix(&root)
        .unwrap_or(&path)
        .to_string_lossy()
        .replace('\\', "/");
    Ok(crate::notes_meta::NoteMeta {
        id: title.clone(),
        title,
        path: path.display().to_string(),
        rel,
    })
}

#[tauri::command]
pub fn note_open(app: AppHandle, path: String) -> Result<String, String> {
    let full = resolve(&app, &path)?;
    fs::read_to_string(full).map_err(|_| "无法读取笔记".to_string())
}

#[tauri::command]
pub fn note_save(app: AppHandle, path: String, content: String) -> Result<(), String> {
    let full = resolve(&app, &path)?;
    atomic_document(&full, content.as_bytes())
        .map_err(|_| "无法保存，请检查权限和剩余空间，原文件已保留".to_string())
}

fn atomic_document(path: &Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let path = if path.is_symlink() {
        path.canonicalize()?
    } else {
        path.to_owned()
    };
    let mut tmp =
        tempfile::NamedTempFile::new_in(path.parent().ok_or(std::io::ErrorKind::InvalidInput)?)?;
    if let Ok(meta) = path.metadata() {
        if !meta.is_file() || meta.permissions().readonly() {
            return Err(std::io::ErrorKind::PermissionDenied.into());
        }
        tmp.as_file().set_permissions(meta.permissions())?;
    }
    tmp.write_all(data)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path).map_err(|e| e.error)?;
    Ok(())
}

#[test]
fn failed_replacement_preserves_document() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("会议.md");
    atomic_document(&path, b"first").unwrap();
    atomic_document(&path, b"second").unwrap();
    let mut perms = path.metadata().unwrap().permissions();
    let old = perms.clone();
    perms.set_readonly(true);
    fs::set_permissions(&path, perms).unwrap();
    assert!(atomic_document(&path, b"bad").is_err());
    assert_eq!(fs::read(&path).unwrap(), b"second");
    fs::set_permissions(&path, old).unwrap();
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
}

/// 删除 = 移到废纸篓（可恢复，macOS 用 Trash 目录；其他平台移动到 .trash）。
#[tauri::command]
pub fn note_delete(app: AppHandle, rel: String) -> Result<(), String> {
    let root = ensure_vault(&app)?;
    let target = tree_path(&root, &rel)?;
    if !target.exists() {
        return Err("文件不存在".into());
    }
    let trash = root.join(".trash");
    if trash.is_symlink() {
        return Err("非法路径".into());
    }
    fs::create_dir_all(&trash).map_err(|_| "无法创建废纸篓".to_string())?;
    let name = target
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    let stamp = uuid::Uuid::new_v4();
    let dst = trash.join(format!("{stamp}-{name}"));
    relocate(&app, &target, &dst)
}

#[derive(Deserialize)]
pub struct ArchivePreview {
    target: String,
    modified_ms: u64,
    size: u64,
}

fn archive_destination(
    root: &Path,
    src: &Path,
    name: &str,
    preview: &ArchivePreview,
) -> Result<PathBuf, String> {
    let dst = tree_path(root, &preview.target)?;
    if !src.is_file()
        || src.extension().and_then(|ext| ext.to_str()) != Some("md")
        || mtime(src) != preview.modified_ms
        || fs::metadata(src).map_err(|_| "无法读取属性")?.len() != preview.size
    {
        return Err("笔记已变化，请刷新后重新预览".into());
    }
    if !name.ends_with(".md")
        || name.len() <= 3
        || name.chars().count() > 83
        || dst.file_name().and_then(|n| n.to_str()) != Some(name)
        || preview.target.split('/').count() > 9
        || preview.target.split('/').any(|part| {
            part.eq_ignore_ascii_case("assets")
                || part.ends_with([' ', '.'])
                || part.contains([':', '*', '?', '"', '<', '>', '|'])
                || part.chars().any(char::is_control)
        })
        || !dst.parent().is_some_and(|dir| dir.is_dir())
    {
        return Err("非法路径".into());
    }
    reject_occupied(&dst).map_err(|_| "目标已存在同名项")?;
    Ok(dst)
}

#[tauri::command]
pub fn note_rename(
    app: AppHandle,
    rel: String,
    new_name: String,
    archive: Option<ArchivePreview>,
) -> Result<String, String> {
    let root = ensure_vault(&app)?;
    let src = tree_path(&root, &rel)?;
    if let Some(preview) = archive {
        if rel.contains(':')
            || rel
                .split('/')
                .any(|part| part.eq_ignore_ascii_case("assets"))
        {
            return Err("非法路径".into());
        }
        let dst = archive_destination(&root, &src, &new_name, &preview)?;
        for key in [&rel, &preview.target] {
            if reject_occupied(&draft_path(&app, key)?).is_err() {
                return Err("请先处理源路径或目标路径的未保存草稿".into());
            }
        }
        relocate(&app, &src, &dst)?;
        return Ok(preview.target);
    }
    if !src.exists() {
        return Err("文件不存在".into());
    }
    if new_name.trim().is_empty() {
        return Err("名称不能为空".into());
    }
    let mut name = new_name.trim().to_string();
    if name.contains('/') || safe_rel(&name).is_err() {
        return Err("无效文件名".into());
    }
    if src.is_file() && !name.ends_with(".md") {
        name.push_str(".md");
    }
    let dst = src.parent().unwrap_or(&root).join(&name);
    if dst.exists() {
        return Err("同名文件已存在".into());
    }
    relocate(&app, &src, &dst)?;
    Ok(dst
        .strip_prefix(&root)
        .unwrap_or(&dst)
        .to_string_lossy()
        .replace('\\', "/"))
}

#[tauri::command]
pub fn note_mkdir(app: AppHandle, dir: String) -> Result<(), String> {
    let root = ensure_vault(&app)?;
    let path = tree_path(&root, &dir)?;
    if path.exists() {
        return Err("同名文件已存在".into());
    }
    fs::create_dir(&path).map_err(|_| "创建目录失败".to_string())
}

#[tauri::command]
pub fn note_props(app: AppHandle, rel: String) -> Result<serde_json::Value, String> {
    let root = ensure_vault(&app)?;
    let p = tree_path(&root, &rel)?;
    let meta = fs::metadata(&p).map_err(|_| "无法读取属性".to_string())?;
    Ok(serde_json::json!({
        "path": p.display().to_string(),
        "rel": tree_path(&root,&rel)?.strip_prefix(&root).unwrap_or(&p).to_string_lossy().replace('\\', "/"),
        "size": meta.len(),
        "modified_ms": mtime(&p),
        "is_dir": meta.is_dir(),
    }))
}

fn index_for(note: &Path) -> PathBuf {
    note.with_file_name(format!(
        ".{}.replay",
        note.file_name().unwrap_or_default().to_string_lossy()
    ))
}
pub(crate) fn replay_index(app: &AppHandle, path: &str) -> Result<PathBuf, String> {
    let note = resolve(app, path)?;
    if !note.is_file()
        || !note
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
    {
        return Err("请先保存 Markdown 笔记".into());
    }
    Ok(index_for(&note))
}
fn move_with_recording(src: &Path, dst: &Path) -> std::io::Result<()> {
    let _guard = crate::replay::WRITE
        .lock()
        .map_err(|_| std::io::Error::other("录音锁异常"))?;
    reject_occupied(dst)?;
    if !src.is_file() {
        return fs::rename(src, dst);
    }
    let old = index_for(src);
    let new = index_for(dst);
    reject_occupied(&new)?;
    reject_occupied(&new.with_extension("replay.pending"))?;
    if old.with_extension("replay.pending").try_exists()? {
        return Err(std::io::Error::other(
            "请先打开笔记恢复未完成录音，再移动或删除",
        ));
    }
    let exists = old.try_exists()?;
    fs::rename(src, dst)?;
    if exists {
        if let Err(e) = fs::rename(old, new) {
            fs::rename(dst, src)?;
            return Err(e);
        }
    }
    Ok(())
}

fn resolve(app: &AppHandle, path: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(path);
    if p.is_absolute() {
        return Ok(p);
    }
    tree_path(&ensure_vault(app)?, path)
}

// ---- 自动保存草稿与崩溃恢复（反馈：异常关闭后可恢复） ----
fn draft_path(app: &AppHandle, key: &str) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "无法访问数据目录".to_string())?;
    #[cfg(feature = "replay-uat")]
    let base = if super::replay_uat::enabled() {
        super::replay_uat::root().join("assets")
    } else {
        base
    };
    let dir = base.join("drafts");
    fs::create_dir_all(&dir).map_err(|_| "无法创建草稿目录".to_string())?;
    let safe = key.replace(['/', '\\'], "_");
    Ok(dir.join(format!("{safe}.json")))
}

#[tauri::command]
pub fn draft_save(app: AppHandle, key: String, content: String) -> Result<(), String> {
    let p = draft_path(&app, &key)?;
    let payload = serde_json::json!({"key":key,"content":content,"ts":now_ms()});
    atomic_document(
        &p,
        &serde_json::to_vec(&payload).map_err(|_| "无法编码草稿")?,
    )
    .map_err(|_| "草稿落盘失败".into())
}

#[tauri::command]
pub fn draft_take(app: AppHandle, key: String) -> Result<Option<String>, String> {
    let p = draft_path(&app, &key)?;
    if !p.exists() {
        return Ok(None);
    }
    let raw = fs::read_to_string(&p).map_err(|_| "读草稿失败".to_string())?;
    let v: serde_json::Value = serde_json::from_str(&raw).map_err(|_| "草稿损坏".to_string())?;
    Ok(v.get("content")
        .and_then(|c| c.as_str())
        .map(|s| s.to_string()))
}

#[tauri::command]
pub fn draft_clear(app: AppHandle, key: String) -> Result<(), String> {
    let p = draft_path(&app, &key)?;
    if p.exists() {
        fs::remove_file(p).map_err(|_| "清理草稿失败".to_string())?;
    }
    Ok(())
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[tauri::command]
pub fn draft_clear_all(app: AppHandle) -> Result<(), String> {
    let base = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "无法访问数据目录".to_string())?;
    let dir = base.join("drafts");
    if dir.exists() {
        for e in fs::read_dir(&dir)
            .map_err(|_| "读取失败".to_string())?
            .flatten()
        {
            let _ = fs::remove_file(e.path());
        }
    }
    Ok(())
}

/// 拖拽移动：把 rel 移动到 target_dir（vault 内相对目录），同名冲突则报错。
#[tauri::command]
pub fn note_move(app: AppHandle, rel: String, target_dir: String) -> Result<(), String> {
    let root = ensure_vault(&app)?;
    let src = tree_path(&root, &rel)?;
    if !src.exists() {
        return Err("源文件不存在".into());
    }
    let dst_dir = if target_dir.trim().is_empty() {
        root.clone()
    } else {
        tree_path(&root, &target_dir)?
    };
    if !dst_dir.is_dir() {
        return Err("目标目录不存在".into());
    }
    // 目录不能移入自身子目录
    if src.is_dir() && dst_dir.starts_with(&src) {
        return Err("不能移动目录到其自身内部".into());
    }
    let name = src.file_name().ok_or("无效文件名")?;
    let dst = dst_dir.join(name);
    if dst.exists() {
        return Err("目标已存在同名项".into());
    }
    relocate(&app, &src, &dst)
}

/// 创建副本（文件名追加 -副本）。
#[tauri::command]
pub fn note_duplicate(app: AppHandle, rel: String) -> Result<String, String> {
    let root = ensure_vault(&app)?;
    let src = tree_path(&root, &rel)?;
    if !src.is_file() {
        return Err("仅支持文件副本".into());
    }
    let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("副本");
    let ext = src.extension().and_then(|s| s.to_str()).unwrap_or("md");
    let mut name = format!("{stem}-副本.{ext}");
    let mut dst = src.with_file_name(&name);
    let mut i = 1;
    while dst.exists()
        || dst.is_symlink()
        || index_for(&dst).exists()
        || index_for(&dst).is_symlink()
    {
        name = format!("{stem}-副本-{i}.{ext}");
        dst = src.with_file_name(&name);
        i += 1;
    }
    let data = fs::read(&src).map_err(|_| "创建副本失败")?;
    new_bytes(&dst, &data)?;
    Ok(dst
        .strip_prefix(&root)
        .unwrap_or(&dst)
        .to_string_lossy()
        .replace('\\', "/"))
}

fn tree_path(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel = safe_rel(rel)?;
    let mut path = root.to_path_buf();
    for part in rel.components() {
        path.push(part.as_os_str());
        if path.is_symlink() {
            return Err("非法路径".into());
        }
    }
    Ok(path)
}

fn new_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or("无效文件名")?)
        .map_err(|_| "无法写入")?;
    temp.write_all(bytes)
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|_| "无法写入")?;
    temp.persist_noclobber(path).map_err(|e| {
        if e.error.kind() == std::io::ErrorKind::AlreadyExists {
            "同名文件已存在"
        } else {
            "无法写入"
        }
    })?;
    Ok(())
}

fn relocate(app: &AppHandle, src: &Path, dst: &Path) -> Result<(), String> {
    let _guard = crate::reference_store::MOVES
        .lock()
        .map_err(|_| "移动失败")?;
    reject_occupied(dst).map_err(|_| "目标已存在同名项")?;
    let plan = crate::reference_store::prepare_move(app, src, dst)?;
    move_with_recording(src, dst).map_err(|_| "移动失败")?;
    plan.commit();
    Ok(())
}

fn reject_occupied(dst: &Path) -> std::io::Result<()> {
    if dst.is_symlink() || dst.try_exists()? {
        return Err(std::io::ErrorKind::AlreadyExists.into());
    }
    Ok(())
}

fn selected(app: &AppHandle, rel: &str) -> Result<PathBuf, String> {
    let root = ensure_vault(app)?;
    let path = tree_path(&root, rel)?;
    if !path.is_file() && !path.is_dir() {
        return Err("文件不存在".into());
    }
    Ok(path)
}

#[tauri::command]
pub fn note_open_tab(app: AppHandle, rel: String) -> Result<String, String> {
    let p = selected(&app, &rel)?;
    if !p.is_file() || !p.extension().is_some_and(|e| e.eq_ignore_ascii_case("md")) {
        return Err("无法打开".into());
    }
    Ok(rel)
}

#[tauri::command]
pub fn note_copy_path(app: AppHandle, rel: String, absolute: bool) -> Result<(), String> {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let path = selected(&app, &rel)?;
    let value = if absolute {
        path.to_string_lossy().into_owned()
    } else {
        rel
    };
    #[cfg(target_os = "macos")]
    let mut cmd = Command::new("/usr/bin/pbcopy");
    #[cfg(target_os = "windows")]
    let mut cmd = Command::new("clip.exe");
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let mut cmd = if std::env::var_os("WAYLAND_DISPLAY").is_some() {
        Command::new("wl-copy")
    } else {
        let mut c = Command::new("xclip");
        c.args(["-selection", "clipboard"]);
        c
    };
    let mut child = cmd
        .env("LC_CTYPE", "UTF-8")
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|_| "无法写入剪贴板")?;
    let sent = child
        .stdin
        .take()
        .is_some_and(|mut p| p.write_all(value.as_bytes()).is_ok());
    if child.wait().is_ok_and(|s| s.success()) && sent {
        Ok(())
    } else {
        Err("无法写入剪贴板".into())
    }
}

fn launch(path: &std::ffi::OsStr, reveal: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let status = {
        let mut cmd = std::process::Command::new("/usr/bin/open");
        if reveal {
            cmd.arg("-R");
        }
        cmd.arg(path).status()
    };
    #[cfg(target_os = "windows")]
    let status = {
        let mut cmd = std::process::Command::new("explorer.exe");
        if reveal {
            cmd.arg("/select,");
        }
        cmd.arg(path).status()
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let status = {
        let p = Path::new(path);
        let target = if reveal { p.parent().unwrap_or(p) } else { p };
        std::process::Command::new("xdg-open").arg(target).status()
    };
    if status.is_ok_and(|s| s.success()) {
        Ok(())
    } else if reveal {
        Err("无法打开访达".into())
    } else {
        Err("无法打开".into())
    }
}

fn obsidian_uri(path: &Path) -> Result<String, String> {
    let mut uri = tauri::Url::parse("obsidian://open").map_err(|_| "无法打开")?;
    uri.query_pairs_mut()
        .append_pair("path", path.to_str().ok_or("非法路径")?);
    Ok(uri.as_str().replace('+', "%20"))
}
fn registered_vault(registry: &serde_json::Value, note: &Path) -> bool {
    registry["vaults"].as_object().is_some_and(|entries| {
        entries
            .values()
            .filter_map(|v| v["path"].as_str())
            .filter_map(|p| fs::canonicalize(p).ok())
            .any(|root| note.starts_with(root))
    })
}
#[tauri::command]
pub fn note_open_obsidian(app: AppHandle, rel: String) -> Result<Option<String>, String> {
    let p = selected(&app, &rel)?;
    if !p.is_file() {
        return Err("无法打开".into());
    }
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let config = app
            .path()
            .config_dir()
            .map_err(|_| "无法打开")?
            .join("obsidian/obsidian.json");
        let registry = fs::read(config)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        if !registered_vault(&registry, &p.canonicalize().map_err(|_| "非法路径")?) {
            #[cfg(target_os = "windows")]
            if !crate::settings::dispatch_obsidian("obsidian://open")? {
                return Err("请先安装 Obsidian".into());
            }
            return Ok(Some(ensure_vault(&app)?.display().to_string()));
        }
    }
    let uri = obsidian_uri(&p)?;
    if crate::settings::dispatch_obsidian(&uri)? {
        return Ok(None);
    }
    Err("请先安装 Obsidian".into())
}
#[tauri::command]
pub fn note_reveal(app: AppHandle, rel: String) -> Result<(), String> {
    launch(selected(&app, &rel)?.as_os_str(), true)
}
#[tauri::command]
pub fn note_open_default(app: AppHandle, rel: String) -> Result<(), String> {
    let p = selected(&app, &rel)?;
    if !p.is_file() || !p.extension().is_some_and(|e| e.eq_ignore_ascii_case("md")) {
        return Err("无法打开".into());
    }
    launch(p.as_os_str(), false)
}

/// 从模型服务端动态加载模型名（OpenAI 兼容 /models）。
#[tauri::command]
pub fn model_list(endpoint: String, api_key: Option<String>) -> Result<Vec<String>, String> {
    let parsed = url::Url::parse(endpoint.trim()).map_err(|_| "在线模型端点 URL 无效")?;
    if !cheersai_note_core::model::allowed_endpoint(&parsed) {
        return Err("端点须为 https 或 127.0.0.1".into());
    }
    let base = endpoint.trim().trim_end_matches('/');
    // 由 chat/completions 端点推导 /models
    let models_url = if base.ends_with("/chat/completions") {
        base.trim_end_matches("/chat/completions").to_string() + "/models"
    } else if base.ends_with("/v1") {
        format!("{base}/models")
    } else {
        format!("{}/models", base.trim_end_matches('/'))
    };
    let agent = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(std::time::Duration::from_secs(10))
        .build();
    let mut req = agent.get(&models_url);
    let endpoint_key = if base.ends_with("/v1") {
        format!("{base}/chat/completions")
    } else {
        base.to_string()
    };
    let api_key = api_key.or_else(|| crate::settings::model_key_read(&endpoint_key));
    if let Some(k) = api_key.as_deref() {
        if !k.is_empty() {
            req = req.set("Authorization", &format!("Bearer {k}"));
        }
    }
    let reply: serde_json::Value = req
        .call()
        .map_err(|e| format!("获取模型列表失败：{e}"))?
        .into_json()
        .map_err(|_| "响应解析失败".to_string())?;
    let list = reply
        .get("data")
        .and_then(|d| d.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|m| m.get("id").and_then(|i| i.as_str()).map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    Ok(list)
}

/// 清理失效条目：删除空目录（磁盘已无文件的空壳），并返回最新树。
#[tauri::command]
pub fn note_prune(app: AppHandle) -> Result<Vec<TreeNode>, String> {
    let root = ensure_vault(&app)?;
    fn prune(dir: &Path) -> bool {
        let Ok(rd) = fs::read_dir(dir) else {
            return false;
        };
        let mut removed_any = false;
        for e in rd.flatten() {
            let p = e.path();
            if !p.is_symlink()
                && p.is_dir()
                && p.file_name()
                    .map(|n| !n.to_string_lossy().starts_with('.') && n != "assets")
                    .unwrap_or(true)
            {
                if prune(&p) {
                    removed_any = true;
                }
                // 空目录移除
                if fs::read_dir(&p)
                    .map(|mut r| r.next().is_none())
                    .unwrap_or(false)
                {
                    let _ = fs::remove_dir(&p);
                }
            }
        }
        removed_any
    }
    prune(&root);
    Ok(build_tree(&root, &root, 0))
}

fn audio_dir_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(config_path(app)?.with_file_name("audio-dir"))
}

#[tauri::command]
pub fn audio_dir_get(app: AppHandle) -> Result<Option<String>, String> {
    Ok(configured_path(&audio_dir_file(&app)?)?.map(|p| p.display().to_string()))
}

#[tauri::command]
pub fn audio_dir_set(app: AppHandle, dir: String) -> Result<(), String> {
    let p = PathBuf::from(dir.trim());
    if dir.trim().is_empty() {
        default_audio(&app)?;
    } else {
        writable(&p)?;
    }
    let f = audio_dir_file(&app)?;
    if let Some(parent) = f.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let tmp = f.with_extension("tmp");
    fs::write(&tmp, dir.trim()).map_err(|_| "写入失败".to_string())?;
    fs::rename(&tmp, &f).map_err(|_| "落盘失败".to_string())
}

fn locale_file(app: &AppHandle) -> PathBuf {
    app.path()
        .app_local_data_dir()
        .unwrap_or_default()
        .join("locale")
}
#[tauri::command]
pub fn locale_get(app: AppHandle) -> Option<String> {
    fs::read_to_string(locale_file(&app))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}
#[tauri::command]
pub fn locale_set(app: AppHandle, locale: String) -> Result<(), String> {
    let f = locale_file(&app);
    if let Some(p) = f.parent() {
        let _ = fs::create_dir_all(p);
    }
    let tmp = f.with_extension("tmp");
    fs::write(&tmp, locale).map_err(|_| "写入失败".to_string())?;
    fs::rename(&tmp, &f).map_err(|_| "落盘失败".to_string())
}

/// 解析录音落盘目录：优先用户配置，否则 vault/assets/recordings。
pub fn audio_target_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(p) = configured_path(&audio_dir_file(app)?)? {
        writable(&p)?;
        return Ok(p);
    }
    default_audio(app)
}
fn default_audio(app: &AppHandle) -> Result<PathBuf, String> {
    let p = ensure_vault(app)?.join("assets/recordings");
    fs::create_dir_all(&p).map_err(|_| "无法创建录音目录，请在文件与链接中重新选择")?;
    writable(&p)?;
    Ok(p)
}

#[test]
fn storage_probe_preserves_files_and_rejects_invalid_paths() {
    let tmp = tempfile::tempdir().unwrap();
    let p = tmp.path();
    let file = p.join("笔记.md");
    fs::write(&file, "keep").unwrap();
    writable(p).unwrap();
    assert_eq!(fs::read_dir(p).unwrap().count(), 1);
    assert_eq!(fs::read_to_string(&file).unwrap(), "keep");
    for bad in [&file, p.join("missing").as_path(), Path::new(".")] {
        assert!(writable(bad).is_err());
    }
    assert!(configured_path(&file).is_err());
}

#[cfg(test)]
#[test]
fn replay_index_follows_note_without_overwriting_orphans() {
    let tmp = tempfile::tempdir().unwrap();
    let a = tmp.path().join("a.md");
    let b = tmp.path().join("b.md");
    fs::write(&a, "note").unwrap();
    fs::write(index_for(&a), "index").unwrap();
    move_with_recording(&a, &b).unwrap();
    assert_eq!(fs::read(index_for(&b)).unwrap(), b"index");
    fs::write(index_for(&a), "orphan").unwrap();
    assert!(move_with_recording(&b, &a).is_err());
    assert!(b.exists());
    assert_eq!(fs::read(index_for(&a)).unwrap(), b"orphan");
}

#[cfg(test)]
mod tree_tests {
    use super::*;

    #[test]
    fn archive_checks_preview_and_moves_recording() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let src = root.join("old.md");
        fs::write(&src, "note").unwrap();
        fs::write(index_for(&src), "audio").unwrap();
        fs::create_dir(root.join("project")).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.join("project"), root.join("alias")).unwrap();
        let mut plan = ArchivePreview {
            target: "project/260101-test.md".into(),
            modified_ms: mtime(&src),
            size: 4,
        };
        let name = "260101-test.md";
        let dst = archive_destination(root, &src, name, &plan).unwrap();
        assert!(!dst.exists());
        plan.size += 1;
        assert!(archive_destination(root, &src, name, &plan).is_err());
        plan.size -= 1;
        assert!(archive_destination(root, &src, "other.md", &plan).is_err());
        fs::write(&dst, "existing").unwrap();
        assert!(archive_destination(root, &src, name, &plan).is_err());
        assert_eq!(fs::read_to_string(&dst).unwrap(), "existing");
        for dir in ["..", "assets", ".hidden", "alias", "missing", "/tmp", "x:y"] {
            plan.target = format!("{dir}/{name}");
            assert!(archive_destination(root, &src, name, &plan).is_err());
        }
        plan.target = "project/260102-test.md".into();
        let dst = archive_destination(root, &src, "260102-test.md", &plan).unwrap();
        move_with_recording(&src, &dst).unwrap();
        assert_eq!(fs::read_to_string(&dst).unwrap(), "note");
        assert_eq!(fs::read_to_string(index_for(&dst)).unwrap(), "audio");
        assert!(!src.exists());
    }

    #[test]
    fn tree_rejects_paths_outside_visible_tree_and_existing_targets() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        for invalid in [
            "",
            "..",
            "/",
            "/tmp/demo.md",
            "../other",
            "x/../a",
            "x/.trash",
            "assets",
            "x//z",
            "x\\z",
        ] {
            assert!(tree_path(root, invalid).is_err(), "{invalid}");
        }
        let path = tree_path(root, "a.md").unwrap();
        new_bytes(&path, b"original").unwrap();
        assert!(new_bytes(&path, b"replacement").is_err());
        let other = tree_path(root, "b.md").unwrap();
        new_bytes(&other, b"second").unwrap();
        assert!(move_with_recording(&other, &path).is_err());
        assert_eq!(fs::read(path).unwrap(), b"original");
        assert_eq!(fs::read(other).unwrap(), b"second");
        assert_eq!(build_tree(root, root, 0).len(), 2);
    }

    #[cfg(unix)]
    #[test]
    fn tree_does_not_follow_directory_links() {
        let temp = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), temp.path().join("linked")).unwrap();
        assert!(tree_path(temp.path(), "linked/test.md").is_err());
        assert!(build_tree(temp.path(), temp.path(), 0).is_empty());
    }

    #[test]
    fn tree_registered_vault_boundary() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        fs::create_dir(root.join("vault")).unwrap();
        let json = serde_json::json!({"vaults":{"id":{"path":root.join("vault")}}});
        assert!(registered_vault(&json, &root.join("vault/sub/a.md")));
        assert!(!registered_vault(&json, &root.join("vault2/a.md")));
    }

    #[test]
    fn obsidian_windows_path_round_trip() {
        let path = r"C:\Users\张三\My Notes\A+B & #1%.md";
        let uri = obsidian_uri(Path::new(path)).unwrap();
        assert!(uri.starts_with("obsidian://open?path=C%3A%5C"));
        let url = tauri::Url::parse(&uri).unwrap();
        assert_eq!(url.query_pairs().count(), 1);
        assert_eq!(url.query_pairs().next().unwrap().1, path);
    }

    #[test]
    fn tree_opens_exact_obsidian_path() {
        let note = Path::new("/var/tmp/课程 1/#标签&A+B?.md");
        let uri = obsidian_uri(note).unwrap();
        assert!(uri.contains("%20") && uri.contains("%2B"));
        let uri = tauri::Url::parse(&uri).unwrap();
        let mut pairs = uri.query_pairs();
        let (k, v) = pairs.next().unwrap();
        assert_eq!(k, "path");
        assert_eq!(v, note.to_string_lossy());
        assert!(pairs.next().is_none());
    }
}
