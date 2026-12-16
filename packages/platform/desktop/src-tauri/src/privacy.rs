use cheersai_note_core::kernel_zero::{CryptoVault, OutboundGate, RedactionProvider};
use serde::Serialize;
use std::{
    fs,
    io::Write,
    net::{Ipv4Addr, SocketAddrV4},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Manager, State};
use tempfile::NamedTempFile;

#[derive(Default)]
pub struct PrivacyState(pub Mutex<Option<CryptoVault>>, Mutex<RecordingSecurity>);
#[derive(Serialize)]
pub struct PrivacyStatus {
    host: Ipv4Addr,
    port: Option<u16>,
    ready: bool,
    versioned: bool,
    unlocked: bool,
}
fn root(app: &AppHandle) -> Result<PathBuf, String> {
    #[cfg(feature = "replay-uat")]
    if crate::replay_uat::enabled() {
        return Ok(crate::replay_uat::root().to_owned());
    }
    app.path()
        .app_local_data_dir()
        .map_err(|_| "无法访问应用数据目录".into())
}
fn provider(address: SocketAddrV4) -> Result<RedactionProvider, String> {
    RedactionProvider::at(address)
        .map_err(|_| "Vault 仅支持 127.0.0.1 或私网 IPv4，端口须在 1–65535 之间".into())
}

fn address_at(dir: &Path) -> Result<Option<SocketAddrV4>, String> {
    let raw = match fs::read_to_string(dir.join("vault-port")) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("Vault 配置读取失败".into()),
    };
    let value = raw.trim();
    let address = match value.parse::<u16>() {
        Ok(port) => SocketAddrV4::new(Ipv4Addr::LOCALHOST, port),
        Err(_) => value.parse().map_err(|_| "Vault 地址配置无效")?,
    };
    Ok(Some(address))
}

pub fn provider_at(dir: &Path) -> Result<RedactionProvider, String> {
    provider(address_at(dir)?.ok_or("Vault 未配置或不可用")?)
}

#[tauri::command]
pub async fn privacy_status(
    app: AppHandle,
    probe: Option<bool>,
    state: State<'_, PrivacyState>,
) -> Result<PrivacyStatus, String> {
    let unlocked = state.0.lock().map_err(|_| "锁状态异常")?.is_some();
    let address = address_at(&root(&app)?)?;
    let service = address.map(provider).transpose()?;
    let status = tauri::async_runtime::spawn_blocking(move || {
        service
            .filter(|_| probe.unwrap_or(true))
            .and_then(|p| p.dictionary_version().ok())
    })
    .await
    .map_err(|_| "探测失败")?;
    Ok(PrivacyStatus {
        host: address.map_or(Ipv4Addr::LOCALHOST, |a| *a.ip()),
        port: address.map(|a| a.port()),
        ready: status.is_some(),
        versioned: matches!(status, Some(Some(_))),
        unlocked,
    })
}
#[tauri::command]
pub fn configure_vault(
    app: AppHandle,
    host: Option<String>,
    port: Option<u16>,
) -> Result<(), String> {
    save_address(&root(&app)?, host.as_deref(), port)
}

fn save_address(dir: &Path, host: Option<&str>, port: Option<u16>) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|_| "无法访问本地设置")?;
    let path = dir.join("vault-port");
    let previous = address_at(dir);
    let saved = match port {
        Some(0) => Err(String::from("端口须在 1–65535 之间")),
        Some(value) => {
            let ip = host
                .unwrap_or("127.0.0.1")
                .trim()
                .parse()
                .map_err(|_| "Vault 地址无效")?;
            let address = SocketAddrV4::new(ip, value);
            provider(address)?;
            let mut tmp = NamedTempFile::new_in(dir).map_err(|_| "无法保存设置")?;
            write!(tmp, "{address}").map_err(|_| "无法保存设置")?;
            tmp.persist(path).map_err(|_| "无法保存设置")?;
            Ok(Some(address))
        }
        None => match fs::remove_file(path) {
            Ok(()) => Ok(None),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err("无法移除设置".into()),
        },
    }?;
    if previous != Ok(saved) {
        crate::settings::rotate_redaction_policy(dir)?;
    }
    Ok(())
}
#[tauri::command]
pub async fn start_local_vault(app: AppHandle) -> Result<bool, String> {
    let dir = root(&app)?;
    let home = app.path().home_dir().map_err(|_| "无法访问用户目录")?;
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(mut child) = start_at(&dir, &home)? {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            return Ok(true);
        }
        Ok(false)
    })
    .await
    .map_err(|_| "Vault 启动任务失败")?
}

fn start_at(dir: &Path, home: &Path) -> Result<Option<std::process::Child>, String> {
    use fs2::FileExt;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    let address = address_at(dir)?.ok_or("Vault 请先保存本机端口")?;
    if *address.ip() != Ipv4Addr::LOCALHOST {
        return Err("Vault 仅可启动 127.0.0.1 本机服务".into());
    }
    let service = provider(address)?;
    // Reusing an existing runtime must not create a second data directory.
    if service.health().is_ok() {
        return Ok(None);
    }
    let data = dir.join("vault-local");
    fs::create_dir_all(&data).map_err(|_| "Vault 无法创建数据目录")?;
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(data.join("start.lock"))
        .map_err(|_| "Vault 无法打开启动锁")?;
    lock.try_lock_exclusive().map_err(|_| "Vault 正在启动")?;
    std::net::TcpListener::bind(address).map_err(|_| "Vault 本机端口不可用")?;
    let bin = if cfg!(windows) {
        "vault-runtime-api.exe"
    } else {
        "vault-runtime-api"
    };
    let runtime = std::env::current_exe().ok()
        .and_then(|exe| Some(exe.parent()?.join(bin)))
        .filter(|file| file.is_file())
        .or_else(|| if cfg!(debug_assertions){Some(home.join("Documents/WorkSpace/CheersAI/subproducts/CheersAI-Vault/apps/vault-runtime-api/target/debug").join(bin))}else{None})
        .ok_or("Vault 本机缺少运行组件")?;
    #[cfg(windows)]
    let runtime = runtime.with_extension("exe");
    if !runtime.is_file() {
        return Err("Vault 本机缺少运行组件".into());
    }
    #[cfg(unix)]
    let mut cmd = {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", r#"umask 077 && exec "$1""#, "vault"])
            .arg(runtime);
        cmd
    };
    #[cfg(not(unix))]
    let mut cmd = Command::new(runtime);
    let mut child = cmd
        .current_dir(&data)
        .env("VAULT_RUNTIME_DATA_DIR", &data)
        .env("VAULT_RUNTIME_BIND_HOST", "127.0.0.1")
        .env("VAULT_RUNTIME_PORT", address.port().to_string())
        .env("VAULT_NOTE_REDACTION", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Vault 启动失败")?;
    let deadline = Instant::now() + Duration::from_secs(60);
    while Instant::now() < deadline {
        if child
            .try_wait()
            .map_err(|_| "Vault 状态读取失败")?
            .is_some()
        {
            return Err("Vault 启动时退出".into());
        }
        if service.health().is_ok() {
            return Ok(Some(child));
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    let _ = child.kill();
    let _ = child.wait();
    Err("Vault 启动超时".into())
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
    verify_key(&check, &vault)?;
    Ok(vault)
}
#[cfg(any(test, target_os = "macos", target_os = "windows"))]
fn verify_key(check: &Path, vault: &CryptoVault) -> Result<(), String> {
    if check.try_exists().map_err(|_| "无法读取密钥状态")? {
        vault
            .read(check, b"key-check")
            .map_err(|_| "已有数据与密钥不匹配")?;
    } else {
        vault
            .save(check, b"key-check", b"CheersAI Note")
            .map_err(|_| "无法写入加密校验文件")?;
    }
    Ok(())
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

// Independent from the AI/configuration vault. Each operation holds a lease
// through its last plaintext use, including detached blocking workers.
#[derive(Default)]
struct RecordingSecurity {
    key: Option<Arc<CryptoVault>>,
    auto_unlock: bool,
    error: Option<String>,
}
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RecordingStatus {
    locked: bool,
    auto_unlock: bool,
}
impl PrivacyState {
    pub(crate) fn recording(&self) -> Result<Arc<CryptoVault>, String> {
        let state = self.1.lock().map_err(|_| "录音锁异常")?;
        state.key.clone().ok_or_else(|| {
            state
                .error
                .clone()
                .unwrap_or_else(|| "录音已锁定，请先解锁".into())
        })
    }
}
fn recording_root(app: &AppHandle) -> Result<PathBuf, String> {
    #[cfg(feature = "replay-uat")]
    if crate::replay_uat::enabled() {
        return Ok(crate::replay_uat::root().to_owned());
    }
    root(app)
}
fn recording_key(dir: &Path) -> Result<CryptoVault, String> {
    #[cfg(feature = "replay-uat")]
    if crate::replay_uat::enabled() {
        static KEY: std::sync::OnceLock<CryptoVault> = std::sync::OnceLock::new();
        return Ok(CryptoVault::unlock(
            KEY.get_or_init(|| CryptoVault::unlock(CryptoVault::generate_key()))
                .clone_key(),
        ));
    }
    unlock(dir)
}
const PREF: &str = "recording-auto-unlock";
fn preference(dir: &Path) -> Result<bool, String> {
    match fs::read(dir.join(PREF)) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "录音自动解锁设置已损坏".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(true),
        Err(_) => Err("无法读取录音自动解锁设置".into()),
    }
}
fn persist(dir: &Path, value: bool) -> Result<(), String> {
    let save = || -> std::io::Result<()> {
        fs::create_dir_all(dir)?;
        let mut tmp = NamedTempFile::new_in(dir)?;
        write!(tmp, "{value}")?;
        tmp.as_file().sync_all()?;
        tmp.persist(dir.join(PREF))?;
        Ok(())
    };
    save().map_err(|_| "无法保存录音自动解锁设置".into())
}
pub fn initialize_recording(app: &AppHandle) {
    let privacy = app.state::<PrivacyState>();
    let mut state = privacy.1.lock().expect("initial recording state");
    state.error = recording_root(app)
        .and_then(|dir| state.start(&dir, recording_key))
        .err();
}
impl RecordingSecurity {
    fn start(
        &mut self,
        dir: &Path,
        open: impl FnOnce(&Path) -> Result<CryptoVault, String>,
    ) -> Result<(), String> {
        self.auto_unlock = preference(dir)?;
        if self.auto_unlock {
            self.key = Some(Arc::new(open(dir)?));
        }
        Ok(())
    }
    fn status(&self) -> RecordingStatus {
        RecordingStatus {
            locked: self.key.is_none(),
            auto_unlock: self.auto_unlock,
        }
    }
    fn set(
        &mut self,
        dir: &Path,
        locked: bool,
        auto_unlock: bool,
        replay: &crate::replay::ReplayState,
        open: impl FnOnce(&Path) -> Result<CryptoVault, String>,
    ) -> Result<RecordingStatus, String> {
        if locked {
            if self
                .key
                .as_ref()
                .is_some_and(|key| Arc::strong_count(key) > 1)
            {
                return Err("录音任务仍在运行，请稍后锁定".into());
            }
            replay.release_after(|| persist(dir, auto_unlock))?;
            self.key = None;
        } else {
            let key = match &self.key {
                Some(key) => key.clone(),
                None => Arc::new(open(dir)?),
            };
            persist(dir, auto_unlock)?;
            self.key = Some(key);
        }
        self.auto_unlock = auto_unlock;
        self.error = None;
        Ok(self.status())
    }
}
#[tauri::command]
pub fn recording_security_status(
    privacy: State<'_, PrivacyState>,
) -> Result<RecordingStatus, String> {
    let state = privacy.1.lock().map_err(|_| "录音锁异常")?;
    if let Some(error) = &state.error {
        return Err(error.clone());
    }
    Ok(state.status())
}
#[tauri::command]
pub fn recording_security_set(
    app: AppHandle,
    privacy: State<'_, PrivacyState>,
    capture: State<'_, crate::capture::CaptureState>,
    replay: State<'_, crate::replay::ReplayState>,
    locked: bool,
    auto_unlock: bool,
) -> Result<RecordingStatus, String> {
    let mut state = privacy.1.lock().map_err(|_| "录音锁异常")?;
    if locked {
        capture.ensure_idle()?;
        #[cfg(feature = "replay-uat")]
        if crate::replay_uat::enabled()
            && app
                .state::<crate::capture::UatChannel>()
                .0
                .lock()
                .map_err(|_| "采集状态异常")?
                .is_some()
        {
            return Err("请先停止录音".into());
        }
    }
    state.set(
        &recording_root(&app)?,
        locked,
        auto_unlock,
        &replay,
        recording_key,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn redaction_policy_tracks_address() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let revision = || fs::read_to_string(dir.join("redaction-policy-id")).unwrap();
        save_address(dir, None, Some(15483)).unwrap();
        let first = revision();
        save_address(dir, Some("127.0.0.1"), Some(15483)).unwrap();
        assert!(save_address(dir, None, Some(0)).is_err());
        assert_eq!(first, revision());
        save_address(dir, Some("192.168.1.2"), Some(15483)).unwrap();
        let second = revision();
        assert_ne!(first, second);
        save_address(dir, None, None).unwrap();
        assert_ne!(second, revision());
    }

    #[test]
    #[ignore = "requires the local rc9 Vault runtime"]
    fn vault_runtime_smoke() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let home = PathBuf::from(std::env::var_os("HOME").unwrap());
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        save_address(dir, None, Some(port)).unwrap();
        let mut child = start_at(dir, &home).unwrap().unwrap();
        let again = start_at(dir, &home);
        let _ = child.kill();
        child.wait().unwrap();
        assert!(again.unwrap().is_none());
    }

    #[test]
    fn vault_rejects_redirect() {
        use std::io::Read;
        use std::net::TcpListener;
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let target = TcpListener::bind("127.0.0.1:0").unwrap();
        let location = target.local_addr().unwrap();
        let service = RedactionProvider::loopback(server.local_addr().unwrap().port());
        let reply = std::thread::spawn(move || {
            let (mut stream, _) = server.accept().unwrap();
            stream.read(&mut [0; 4096]).unwrap();
            write!(
                stream,
                "HTTP/1.1 302 Found\r\nLocation: http://{location}/\r\nContent-Length: 0\r\n\r\n"
            )
            .unwrap();
        });
        assert!(service.health().is_err());
        reply.join().unwrap();
        target.set_nonblocking(true).unwrap();
        assert_eq!(
            target.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }

    #[test]
    fn vault_addresses() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        assert!(start_at(dir, dir).is_err());
        fs::write(dir.join("vault-port"), "15483\n").unwrap();
        let scope = || provider_at(dir).unwrap().cache_scope();
        assert_eq!(scope(), "http://127.0.0.1:15483");
        for ip in ["10.0.0.1", "172.31.0.1", "192.168.1.2"] {
            save_address(dir, Some(ip), Some(443)).unwrap();
            assert_eq!(scope(), format!("https://{ip}:443"));
            assert!(start_at(dir, dir).unwrap_err().contains("127.0.0.1"));
        }
        for bad in [
            "localhost",
            "127.0.0.2",
            "172.32.0.1",
            "8.8.8.8",
            "http://10.0.0.1",
            "::1",
        ] {
            assert!(save_address(dir, Some(bad), Some(80)).is_err());
        }
        assert!(save_address(dir, None, Some(0)).is_err());
        assert_eq!(scope(), "https://192.168.1.2:443");
        save_address(dir, None, None).unwrap();
        assert!(provider_at(dir).is_err());
    }

    #[test]
    fn recording_lock_is_independent_and_recovers_after_key_failure() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let replay = crate::replay::ReplayState::default();
        let privacy = PrivacyState::default();
        let secret = CryptoVault::generate_key();
        let open = |dir: &Path| {
            let key = CryptoVault::unlock(secret.clone());
            verify_key(&dir.join("key-check.enc"), &key)?;
            Ok(key)
        };
        assert!(crate::dictionary::key(&privacy).is_err());
        privacy.1.lock().unwrap().start(dir, open).unwrap();
        assert!(privacy.0.lock().unwrap().is_none());
        assert!(crate::dictionary::key(&privacy).is_ok());
        assert!(privacy.recording().is_ok());
        let set = |locked, auto| {
            privacy
                .1
                .lock()
                .unwrap()
                .set(dir, locked, auto, &replay, open)
        };
        set(false, true).unwrap();
        let active = privacy.recording().unwrap();
        assert!(set(true, false).is_err());
        assert!(preference(dir).unwrap());
        drop(active);
        let status = set(true, false).unwrap();
        assert_eq!(
            serde_json::to_value(status).unwrap(),
            serde_json::json!({"locked":true,"autoUnlock":false})
        );
        assert!(!preference(dir).unwrap());
        let mut restarted = RecordingSecurity::default();
        restarted
            .start(dir, |_| panic!("must not access keychain"))
            .unwrap();
        assert!(restarted.status().locked);
        *privacy.0.lock().unwrap() = Some(open(dir).unwrap());
        assert!(privacy.recording().is_err());
        let check = dir.join("key-check.enc");
        let bytes = fs::read(&check).unwrap();
        assert!(verify_key(&check, &CryptoVault::unlock(CryptoVault::generate_key())).is_err());
        fs::write(&check, b"corrupt").unwrap();
        assert!(set(false, true).is_err());
        assert!(privacy.recording().is_err());
        assert!(!preference(dir).unwrap());
        fs::write(&check, bytes).unwrap();
        assert!(!set(false, false).unwrap().locked);
        assert!(privacy.recording().is_ok());
        assert!(!preference(dir).unwrap());
        fs::write(dir.join(PREF), b"broken").unwrap();
        assert!(preference(dir).is_err());
    }
}
