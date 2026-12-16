//! 组件管理命令层（CR-007 + D-025）：状态查询 / SHA 校验 / 本地资源目录。
//!
//! 用户资产约定：本地已下载的 `models/` 与 `alignment-runtime/` 保留不删除；
//! 安装版可通过「本地资源目录」复用它们（D-025）。

use cheersai_note_core::components::{
    probe_url, verify_sha256, ComponentId, ComponentResolver, ComponentState,
};
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Manager, State};

pub struct ComponentStateResource {
    pub resolver: Mutex<ComponentResolver>,
    pub components_root: PathBuf,
    pub resource_root: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ComponentView {
    pub id: ComponentId,
    pub label: &'static str,
    pub installed: bool,
    pub path: Option<PathBuf>,
    pub reason: Option<String>,
}

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map_err(|_| "无法访问应用数据目录".into())
}

fn check_pack(id: ComponentId, dir: &std::path::Path) -> Result<(), String> {
    let files: &[&str] = match id {
        ComponentId::AsrPack => &[
            "zipformer/encoder-epoch-99-avg-1.int8.onnx",
            "zipformer/decoder-epoch-99-avg-1.int8.onnx",
            "zipformer/joiner-epoch-99-avg-1.int8.onnx",
            "zipformer/tokens.txt",
            "silero_vad.onnx",
        ],
        ComponentId::AlignPack => {
            if cfg!(windows) {
                &["python.exe"]
            } else {
                &["bin/python3.11"]
            }
        }
    };
    for file in files {
        let path = dir.join(file);
        if !fs::File::open(&path)
            .and_then(|f| f.metadata())
            .is_ok_and(|m| m.is_file() && m.len() > 0)
        {
            return Err(format!("请在核心插件中补齐可读文件 {}", path.display()));
        }
    }
    Ok(())
}

fn state_view(mut s: ComponentState) -> ComponentView {
    if let Some(ref p) = s.path {
        if let Err(e) = check_pack(s.id, p) {
            s.installed = false;
            s.reason = Some(e);
        }
    }
    ComponentView {
        label: s.id.label(),
        id: s.id,
        installed: s.installed,
        path: s.path,
        reason: s.reason,
    }
}

fn local_resources_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(root(app)?.join("local-resources"))
}

fn read_local_root(app: &AppHandle) -> Option<PathBuf> {
    let s = fs::read_to_string(local_resources_file(app).ok()?).ok()?;
    let s = s.trim();
    if s.is_empty() {
        None
    } else {
        Some(PathBuf::from(s))
    }
}

fn write_local_root(app: &AppHandle, dir: &str) -> Result<(), String> {
    let f = local_resources_file(app)?;
    fs::create_dir_all(f.parent().unwrap_or(std::path::Path::new(".")))
        .map_err(|_| "无法创建配置目录".to_string())?;
    let tmp = f.with_extension("tmp");
    fs::write(&tmp, dir).map_err(|_| "无法写入".to_string())?;
    fs::rename(&tmp, &f).map_err(|_| "落盘失败".to_string())
}

/// 初始化（setup 调用）。
pub fn init(app: &AppHandle) -> Result<ComponentStateResource, String> {
    let components_root = ensure_components_dir(app)?;
    let resource_root = app.path().resource_dir().unwrap_or_default();
    let local = read_local_root(app).or_else(autodetect_local_root);
    let resolver = ComponentResolver::new(components_root.clone(), resource_root.clone())
        .with_local_root(local);
    Ok(ComponentStateResource {
        resolver: Mutex::new(resolver),
        components_root,
        resource_root,
    })
}

#[tauri::command]
pub fn component_list(rs: State<'_, ComponentStateResource>) -> Vec<ComponentView> {
    let r = rs.resolver.lock().unwrap_or_else(|e| e.into_inner());
    [ComponentId::AsrPack, ComponentId::AlignPack]
        .into_iter()
        .map(|id| state_view(r.state(id)))
        .collect()
}

#[tauri::command]
pub fn component_probe_url(url: String) -> Result<u16, String> {
    probe_url(&url)
}

#[tauri::command]
pub fn component_verify(path: String, sha256: String) -> Result<(), String> {
    verify_sha256(&PathBuf::from(path), &sha256)
}

#[tauri::command]
pub fn component_install(manifest_url: String, sha256: String) -> Result<(), String> {
    let _ = (manifest_url, sha256);
    Err("请在设置中选择已下载的本地资源目录，尚未安装组件".into())
}

/// D-025：设置本地扩展包资源目录（含 models/ 与 alignment-runtime/）。
#[tauri::command]
pub fn component_set_local_root(
    app: AppHandle,
    rs: State<'_, ComponentStateResource>,
    dir: String,
) -> Result<Vec<ComponentView>, String> {
    let trimmed = dir.trim();
    let path = PathBuf::from(trimmed);
    if !trimmed.is_empty() {
        if !path.is_absolute() || !path.is_dir() {
            return Err("请选择存在的完整资源目录".into());
        }
        let mut found = false;
        let mut reason = None;
        for (name, id) in [
            ("models", ComponentId::AsrPack),
            ("alignment-runtime", ComponentId::AlignPack),
        ] {
            let pack = path.join(name);
            if pack.is_dir() {
                match check_pack(id, &pack) {
                    Ok(()) => found = true,
                    Err(e) => reason = Some(e),
                }
            }
        }
        if !found {
            return Err(reason
                .unwrap_or_else(|| "请选择包含 models 或 alignment-runtime 的上一级目录".into()));
        }
    }
    write_local_root(&app, trimmed)?;
    let local = if trimmed.is_empty() {
        autodetect_local_root()
    } else {
        Some(path)
    };
    {
        let mut guard = rs.resolver.lock().unwrap_or_else(|e| e.into_inner());
        *guard = ComponentResolver::new(rs.components_root.clone(), rs.resource_root.clone())
            .with_local_root(local);
    }
    Ok(component_list(rs))
}

#[tauri::command]
pub fn component_local_root(app: AppHandle) -> Option<String> {
    read_local_root(&app).map(|p| p.display().to_string())
}

pub fn ensure_components_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = root(app)?.join("components");
    fs::create_dir_all(&dir).map_err(|_| "无法创建组件目录".to_string())?;
    Ok(dir)
}

/// D-025：未配置本地资源时，自动探测常见位置（源码仓 / 用户目录），
/// 让「本地已下载但未手动指定」的场景也能直接用（用户反馈）。
fn autodetect_local_root() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    // 源码开发仓：app 可执行文件所在 target/release/... 向上找含 models 的祖先
    if let Ok(exe) = std::env::current_exe() {
        let mut p = exe.as_path();
        for _ in 0..8 {
            if let Some(parent) = p.parent() {
                let c = parent.join("models");
                if c.is_dir() {
                    candidates.push(parent.to_path_buf());
                    break;
                }
                p = parent;
            } else {
                break;
            }
        }
    }
    // 常见用户目录
    if let Some(home) = dirs_home() {
        for sub in [
            "Documents/CheersAI Note",
            "Documents/CheersAI-Note",
            "CheersAI-Note",
        ] {
            let c = home.join(sub);
            if c.join("models").is_dir() {
                candidates.push(c);
            }
        }
    }
    candidates.into_iter().next()
}

fn dirs_home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

#[test]
fn incomplete_speech_pack_is_not_installed() {
    let tmp = tempfile::tempdir().unwrap();
    assert!(check_pack(ComponentId::AsrPack, tmp.path()).is_err());
    fs::create_dir(tmp.path().join("zipformer")).unwrap();
    for file in [
        "encoder-epoch-99-avg-1.int8.onnx",
        "decoder-epoch-99-avg-1.int8.onnx",
        "joiner-epoch-99-avg-1.int8.onnx",
        "tokens.txt",
    ] {
        fs::write(tmp.path().join("zipformer").join(file), b"fixture").unwrap();
    }
    assert!(check_pack(ComponentId::AsrPack, tmp.path())
        .unwrap_err()
        .contains("silero_vad"));
    fs::write(tmp.path().join("silero_vad.onnx"), b"fixture").unwrap();
    check_pack(ComponentId::AsrPack, tmp.path()).unwrap();
}
