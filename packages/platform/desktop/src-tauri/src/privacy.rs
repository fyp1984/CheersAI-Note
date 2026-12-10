use cheersai_note_core::kernel_zero::{CryptoVault, OutboundGate, RedactionProvider};
use serde::Serialize;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager, State};
use tempfile::NamedTempFile;

#[derive(Default)]
pub struct PrivacyState(pub Mutex<Option<CryptoVault>>);
#[derive(Serialize)]
pub struct PrivacyStatus {
    port: Option<u16>,
    ready: bool,
    unlocked: bool,
}
fn root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map_err(|_| "无法访问应用数据目录".into())
}
fn port_at(path: &Path) -> Result<Option<u16>, String> {
    match fs::read_to_string(path.join("vault-port")) {
        Ok(v) => v
            .parse::<u16>()
            .map(Some)
            .map_err(|_| "Vault 端口配置无效".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("无法读取 Vault 配置".into()),
    }
}
#[tauri::command]
pub async fn privacy_status(
    app: AppHandle,
    state: State<'_, PrivacyState>,
) -> Result<PrivacyStatus, String> {
    let unlocked = state.0.lock().map_err(|_| "锁状态异常")?.is_some();
    let port = port_at(&root(&app)?)?;
    let ready = tauri::async_runtime::spawn_blocking(move || {
        port.is_some_and(|p| RedactionProvider::loopback(p).health().is_ok())
    })
    .await
    .map_err(|_| "探测失败")?;
    Ok(PrivacyStatus {
        port,
        ready,
        unlocked,
    })
}
#[tauri::command]
pub fn configure_vault(app: AppHandle, port: Option<u16>) -> Result<(), String> {
    let dir = root(&app)?;
    fs::create_dir_all(&dir).map_err(|_| "无法访问本地设置")?;
    let path = dir.join("vault-port");
    match port {
        Some(0) => Err("端口须在 1–65535 之间".into()),
        Some(value) => {
            let mut tmp = NamedTempFile::new_in(dir).map_err(|_| "无法保存设置")?;
            write!(tmp, "{value}").map_err(|_| "无法保存设置")?;
            tmp.persist(path).map_err(|_| "无法保存设置")?;
            Ok(())
        }
        None => match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("无法移除设置".into()),
        },
    }
}
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn unlock(dir: &Path) -> Result<CryptoVault, String> {
    use fs2::FileExt;
    use zeroize::Zeroizing;
    fs::create_dir_all(dir).map_err(|_| "无法创建数据目录")?;
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("key.lock"))
        .map_err(|_| "无法访问密钥锁")?;
    lock.lock_exclusive().map_err(|_| "无法锁定密钥")?;
    let entry = keyring::Entry::new("com.cheersai.note", "local-storage-v1")
        .map_err(|_| "系统钥匙串不可用")?;
    let check = dir.join("key-check.enc");
    let key = match entry.get_secret() {
        Ok(raw) => {
            let raw = Zeroizing::new(raw);
            let mut key = Zeroizing::new([0u8; 32]);
            if raw.len() != 32 {
                return Err("密钥格式错误".into());
            }
            key.copy_from_slice(&raw);
            key
        }
        Err(keyring::Error::NoEntry) if !check.try_exists().map_err(|_| "无法读取密钥状态")? =>
        {
            let key = CryptoVault::generate_key();
            entry
                .set_secret(key.as_slice())
                .map_err(|_| "系统未保存密钥")?;
            key
        }
        Err(_) => return Err("系统钥匙串未解锁或密钥缺失".into()),
    };
    let vault = CryptoVault::unlock(key);
    if check.exists() {
        vault
            .read(&check, b"key-check")
            .map_err(|_| "已有数据与密钥不匹配")?;
    } else {
        vault
            .save(&check, b"key-check", b"CheersAI Note")
            .map_err(|_| "无法写入加密校验文件")?;
    }
    Ok(vault)
}
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn unlock(_: &Path) -> Result<CryptoVault, String> {
    Err("此桌面平台尚未接入系统钥匙串".into())
}
#[tauri::command]
pub fn set_storage_lock(
    app: AppHandle,
    state: State<'_, PrivacyState>,
    locked: bool,
) -> Result<(), String> {
    let mut slot = state.0.lock().map_err(|_| "锁状态异常")?;
    if locked {
        *slot = None;
    } else if slot.is_none() {
        *slot = Some(unlock(&root(&app)?)?);
    }
    Ok(())
}
#[tauri::command]
pub fn export_audit(app: AppHandle, state: State<'_, PrivacyState>) -> Result<String, String> {
    let slot = state.0.lock().map_err(|_| "锁状态异常")?;
    let dir = root(&app)?;
    let gate = OutboundGate {
        directory: &dir,
        crypto: slot.as_ref().ok_or("请先解锁")?,
        provider: None,
    };
    let docs = app.path().document_dir().map_err(|_| "文稿目录不可用")?;
    let mut file = tempfile::Builder::new()
        .prefix("CheersAI-Note-audit-")
        .suffix(".jsonl")
        .tempfile_in(docs)
        .map_err(|_| "无法导出日志")?;
    gate.export_audit(&mut file).map_err(|e| e.to_string())?;
    let (_, path) = file.keep().map_err(|_| "无法保存日志")?;
    Ok(path.display().to_string())
}
