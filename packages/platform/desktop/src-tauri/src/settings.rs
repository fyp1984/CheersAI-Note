//! CR-004/CR-005 命令层：配置库、模型三态、Vault 委托、敏感词、知识库来源。
//! 所有安全机制委托 Vault；Note 不重造轮子、不实现第二套脱敏。

use cheersai_note_core::{
    config::{AppConfig, ConfigStore, ModelInstallCapability},
    kernel_zero::CryptoVault,
    knowledge::source::{index_local_markdown, KnowledgeSource, KnowledgeSourceKind},
    model::{self, Route},
    question::{QuestionCategory, QuestionList},
    sensitivity::{SensitiveTermAnnotation, SensitivityScope, VaultTermRequest},
};
use serde::Serialize;
use std::{fs, path::PathBuf};
use tauri::{AppHandle, Manager, State};

use super::privacy::PrivacyState;

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    #[cfg(feature = "replay-uat")]
    if crate::replay_uat::enabled() {
        return Ok(crate::replay_uat::root().to_owned());
    }
    app.path()
        .app_local_data_dir()
        .map_err(|_| "无法访问应用数据目录".into())
}

fn store(app: &AppHandle, privacy: &State<'_, PrivacyState>) -> Result<ConfigStore, String> {
    let slot = privacy.0.lock().map_err(|_| "锁状态异常")?;
    let vault = slot.as_ref().ok_or("请先解锁本地存储")?;
    Ok(ConfigStore::new(
        &root(app)?,
        CryptoVault::unlock(vault.clone_key()),
    ))
}

#[derive(Debug, Serialize)]
pub struct ModelRouteView {
    pub route: String,
    pub detail: String,
}

#[tauri::command]
pub fn config_load(
    app: AppHandle,
    privacy: State<'_, PrivacyState>,
    session_id: Option<String>,
) -> Result<AppConfig, String> {
    store(&app, &privacy)?.load(session_id.as_deref())
}

#[tauri::command]
pub fn config_save(
    app: AppHandle,
    privacy: State<'_, PrivacyState>,
    cfg: AppConfig,
    session_id: Option<String>,
    model_only: Option<bool>,
) -> Result<(), String> {
    let s = store(&app, &privacy)?;
    if model_only == Some(true) {
        if session_id.is_some() {
            return Err("模型设置仅支持全局保存".into());
        }
        return save_model(&s, &root(&app)?, cfg.model);
    }
    let changed = s
        .load(session_id.as_deref())
        .is_ok_and(|prior| prior.active_sensitive_terms_ref != cfg.active_sensitive_terms_ref);
    if let Some(id) = session_id {
        s.save_session(&id, &cfg)
    } else {
        s.save_global(&cfg)
    }?;
    if changed {
        rotate_redaction_policy(&root(&app)?)?;
    }
    Ok(())
}

// Generation reads the global store on each request. Merge only the model
// so a stale settings panel cannot overwrite other preferences.
fn save_model(
    store: &ConfigStore,
    directory: &std::path::Path,
    mut next: cheersai_note_core::config::ModelConfig,
) -> Result<(), String> {
    use cheersai_note_core::config::ModelMode;
    let mut cfg = store.load(None)?;
    match next.mode {
        ModelMode::Rules => {
            // Precheck verifies the LAN profile whenever this provider is set.
            cfg.model.mode = ModelMode::Rules;
            if cfg.model.provider == "lan-ollama" {
                cfg.model.provider.clear();
                cfg.model.endpoint.clear();
                cfg.model.model_id.clear();
            }
        }
        ModelMode::Local => return Err("当前版本未启用本地模型推理".into()),
        ModelMode::Online => {
            next.model_id = next.model_id.trim().to_owned();
            if next.model_id.is_empty() {
                return Err("请选择或填写模型名称".into());
            }
            next.endpoint = next.endpoint.trim().to_owned();
            let base = next.endpoint.trim_end_matches('/');
            if base.ends_with("/v1") {
                next.endpoint = format!("{base}/chat/completions");
            }
            cfg.model = next;
            if let Route::Online { endpoint, .. } = model::route(&cfg)? {
                if cfg.model.provider == "lan-ollama" && !model::pinned_ollama(directory, &endpoint)
                {
                    return Err("局域网模型端点与预设不匹配".into());
                }
            }
        }
    }
    store.save_global(&cfg)
}

#[test]
fn model_settings_apply_on_next_read() {
    use cheersai_note_core::config::ModelMode;
    let dir = tempfile::tempdir().unwrap();
    let store = ConfigStore::new(dir.path(), CryptoVault::unlock(CryptoVault::generate_key()));
    let mut cfg = AppConfig::default();
    cfg.model.provider = "lan-ollama".into();
    cfg.model.mode = ModelMode::Online;
    store.save_global(&cfg).unwrap();
    cfg.model.mode = ModelMode::Rules;
    save_model(&store, dir.path(), cfg.model.clone()).unwrap();
    let saved = store.load(None).unwrap();
    assert_eq!(model::route(&saved).unwrap(), Route::Rules);
    assert!(saved.model.provider.is_empty());
    cfg.model.mode = ModelMode::Online;
    cfg.model.provider = "openai".into();
    cfg.model.endpoint = "https://example.invalid/v1/".into();
    assert!(save_model(&store, dir.path(), cfg.model.clone()).is_err());
    assert_eq!(
        model::route(&store.load(None).unwrap()).unwrap(),
        Route::Rules
    );
    cfg.model.model_id = " chat ".into();
    save_model(&store, dir.path(), cfg.model).unwrap();
    let saved = store.load(None).unwrap();
    assert_eq!(saved.model.model_id, "chat");
    assert_eq!(
        saved.model.endpoint,
        "https://example.invalid/v1/chat/completions"
    );
}

/// EV-9：设备对本地模型安装条件的事实判定。
/// 桌面层探测真实 RAM/磁盘/芯片后传入；core 只做阈值判定。
#[tauri::command]
pub fn model_install_capability(
    ram_gb: u32,
    free_disk_gb: u32,
    supported_chip: bool,
) -> ModelInstallCapability {
    ModelInstallCapability::evaluate(ram_gb, free_disk_gb, supported_chip)
}

#[tauri::command]
pub fn model_route(cfg: AppConfig) -> Result<ModelRouteView, String> {
    match model::route(&cfg)? {
        Route::Rules => Ok(ModelRouteView {
            route: "rules".into(),
            detail: "确定性本地规则（零出域）".into(),
        }),
        Route::Local { model_id } => Ok(ModelRouteView {
            route: "local".into(),
            detail: format!("本地模型 {model_id}（可选安装）"),
        }),
        Route::Online { model_id, .. } => Ok(ModelRouteView {
            route: "online".into(),
            detail: format!("在线模型 {model_id}（经 Vault 脱敏后出域）"),
        }),
    }
}

/// EV-16/17：构造写入 Vault 的敏感词请求（UI 拿到后经 Vault API 写入）。
#[tauri::command]
pub fn sensitivity_request(
    term: String,
    scope: String,
    doc_id: Option<String>,
) -> Result<VaultTermRequest, String> {
    let scope = match scope.as_str() {
        "global" => SensitivityScope::Global,
        "document" => SensitivityScope::Document,
        other => return Err(format!("未知敏感词范围：{other}")),
    };
    SensitiveTermAnnotation {
        term,
        scope,
        doc_id,
    }
    .vault_request()
}

/// EV-19：扫描本地 Obsidian/Markdown 目录作为提问来源（只索引，不改文件）。
#[tauri::command]
pub fn knowledge_scan(path: String, max_files: Option<usize>) -> Result<usize, String> {
    let idx = index_local_markdown(&PathBuf::from(path), max_files.unwrap_or(200))?;
    Ok(idx.len())
}

#[tauri::command]
pub fn knowledge_source_kinds() -> Vec<KnowledgeSource> {
    vec![
        KnowledgeSource {
            kind: KnowledgeSourceKind::SessionBlocks,
            path: None,
            document_count: 0,
        },
        KnowledgeSource {
            kind: KnowledgeSourceKind::LocalFiles,
            path: None,
            document_count: 0,
        },
        KnowledgeSource {
            kind: KnowledgeSourceKind::ObsidianVault,
            path: None,
            document_count: 0,
        },
        KnowledgeSource {
            kind: KnowledgeSourceKind::BuiltinVault,
            path: None,
            document_count: 0,
        },
    ]
}

/// EV-18：模型挑选入待用 + 手动增删（会话级持久化由 config 库承载）。
#[tauri::command]
pub fn question_list_add_model(
    app: AppHandle,
    privacy: State<'_, PrivacyState>,
    session_id: String,
    q: cheersai_note_core::question::CopilotQuestion,
) -> Result<(), String> {
    // 待用清单以会话配置的一部分持久化；此处用独立文件，键名明确。
    use cheersai_note_core::kernel_zero::CryptoVault;
    let dir = root(&app)?;
    let slot = privacy.0.lock().map_err(|_| "锁状态异常")?;
    let vault = slot.as_ref().ok_or("请先解锁本地存储")?;
    let crypto = CryptoVault::unlock(vault.clone_key());
    let path = dir
        .join("sessions")
        .join(&session_id)
        .join("questions.cn01");
    fs::create_dir_all(path.parent().unwrap()).map_err(|_| "无法创建会话目录".to_string())?;
    let mut list: QuestionList = if path.exists() {
        let raw = crypto
            .read(&path, format!("questions/{session_id}").as_bytes())
            .map_err(|_| "待用清单损坏".to_string())?;
        serde_json::from_slice(&raw).unwrap_or_default()
    } else {
        QuestionList::new()
    };
    list.add_model(q)?;
    let bytes = serde_json::to_vec(&list).map_err(|_| "序列化失败".to_string())?;
    crypto
        .save(&path, format!("questions/{session_id}").as_bytes(), &bytes)
        .map_err(|_| "待用清单保存失败".to_string())
}

#[tauri::command]
pub fn question_list_add_manual(
    app: AppHandle,
    privacy: State<'_, PrivacyState>,
    session_id: String,
    text: String,
    category: String,
) -> Result<(), String> {
    use cheersai_note_core::kernel_zero::CryptoVault;
    let cat = match category.as_str() {
        "clarify" => QuestionCategory::Clarify,
        "assumption" => QuestionCategory::Assumption,
        "evidence" => QuestionCategory::Evidence,
        "perspective" => QuestionCategory::Perspective,
        "consequence" => QuestionCategory::Consequence,
        _ => QuestionCategory::Metacognition,
    };
    let dir = root(&app)?;
    let slot = privacy.0.lock().map_err(|_| "锁状态异常")?;
    let vault = slot.as_ref().ok_or("请先解锁本地存储")?;
    let crypto = CryptoVault::unlock(vault.clone_key());
    let path = dir
        .join("sessions")
        .join(&session_id)
        .join("questions.cn01");
    fs::create_dir_all(path.parent().unwrap()).map_err(|_| "无法创建会话目录".to_string())?;
    let mut list: QuestionList = if path.exists() {
        let raw = crypto
            .read(&path, format!("questions/{session_id}").as_bytes())
            .map_err(|_| "待用清单损坏".to_string())?;
        serde_json::from_slice(&raw).unwrap_or_default()
    } else {
        QuestionList::new()
    };
    list.add_manual(text, cat);
    let bytes = serde_json::to_vec(&list).map_err(|_| "序列化失败".to_string())?;
    crypto
        .save(&path, format!("questions/{session_id}").as_bytes(), &bytes)
        .map_err(|_| "待用清单保存失败".to_string())
}

/// 主题配置持久化（D-005）：存加密配置库旁的小文件，或复用 config。
#[tauri::command]
pub fn theme_load(app: AppHandle) -> Result<serde_json::Value, String> {
    let path = root(&app)?.join("theme.json");
    if !path.exists() {
        return Ok(serde_json::Value::Null);
    }
    let raw = fs::read_to_string(path).map_err(|_| "无法读取主题配置".to_string())?;
    serde_json::from_str(&raw).map_err(|_| "主题配置无效".to_string())
}

#[tauri::command]
pub fn theme_save(app: AppHandle, cfg: serde_json::Value) -> Result<(), String> {
    let dir = root(&app)?;
    fs::create_dir_all(&dir).map_err(|_| "无法创建配置目录".to_string())?;
    let path = dir.join("theme.json");
    let tmp = dir.join("theme.json.tmp");
    let raw = serde_json::to_string(&cfg).map_err(|_| "主题序列化失败".to_string())?;
    fs::write(&tmp, raw).map_err(|_| "无法写入主题配置".to_string())?;
    fs::rename(&tmp, &path).map_err(|_| "主题落盘失败".to_string())
}

/// EV/D-008：Obsidian 调起（已装深链 / 未装跳下载）。
#[tauri::command]
pub fn obsidian_open(vault: Option<String>, file: Option<String>) -> Result<String, String> {
    let uri = obsidian_link(vault.as_deref(), file.as_deref());
    dispatch_obsidian(&uri).map(|opened| if opened { "obsidian" } else { "download" }.into())
}

fn obsidian_link(vault: Option<&str>, file: Option<&str>) -> String {
    let mut url = "obsidian://open".to_string();
    if let Some(v) = vault {
        url.push_str(&format!("?vault={}", urlencode(v)));
    }
    if let Some(f) = file {
        let sep = if url.contains('?') { "&" } else { "?" };
        url.push_str(&format!("{sep}file={}", urlencode(f)));
    }
    url
}

/// true 表示系统接受了深链，false 表示已打开下载页。
pub(crate) fn dispatch_obsidian(uri: &str) -> Result<bool, String> {
    const DOWNLOAD: &str = "https://obsidian.md/download";
    #[cfg(target_os = "windows")]
    {
        match shell_open(uri) {
            Ok(()) => return Ok(true),
            Err(2 | 3 | 31) => {} // 文件、路径或协议关联缺失
            Err(_) => return Err("无法打开".into()),
        }
        // 未注册协议的常见安装位置。直接传递单个参数，避免 cmd 解释 URI。
        for (base, relative) in [
            ("LOCALAPPDATA", r"Programs\Obsidian\Obsidian.exe"),
            ("LOCALAPPDATA", r"Obsidian\Obsidian.exe"),
            ("ProgramFiles", r"Obsidian\Obsidian.exe"),
            ("ProgramFiles(x86)", r"Obsidian\Obsidian.exe"),
        ] {
            let Some(dir) = std::env::var_os(base) else {
                continue;
            };
            let exe = std::path::PathBuf::from(dir).join(relative);
            if exe.is_absolute() && exe.is_file() {
                std::process::Command::new(exe)
                    .arg(uri)
                    .spawn()
                    .map_err(|_| "无法打开")?;
                return Ok(true);
            }
        }
        shell_open(DOWNLOAD).map_err(|_| "无法打开")?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        #[cfg(target_os = "macos")]
        let opener = "/usr/bin/open";
        #[cfg(not(target_os = "macos"))]
        let opener = "xdg-open";
        let open = |url: &str| {
            std::process::Command::new(opener)
                .arg(url)
                .status()
                .map(|status| status.success())
                .map_err(|_| "无法打开")
        };
        if open(uri)? {
            return Ok(true);
        }
        if !open(DOWNLOAD)? {
            return Err("无法打开".into());
        }
    }
    Ok(false)
}

#[cfg(target_os = "windows")]
fn shell_open(uri: &str) -> Result<(), isize> {
    use std::ptr::null;
    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut std::ffi::c_void,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show: i32,
        ) -> isize;
    }
    let target: Vec<u16> = uri.encode_utf16().chain([0]).collect();
    // SAFETY: target 是调用期间有效的 NUL 结尾 UTF-16 字符串，其余指针为可选参数。
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            null(),
            target.as_ptr(),
            null(),
            null(),
            1,
        )
    };
    if result > 32 {
        Ok(())
    } else {
        Err(result)
    }
}

#[test]
fn obsidian_links_encode_each_argument() {
    assert_eq!(obsidian_link(None, None), "obsidian://open");
    assert_eq!(
        obsidian_link(None, Some("a b")),
        "obsidian://open?file=a%20b"
    );
    assert_eq!(
        obsidian_link(Some("A&B"), Some("中/# +%")),
        "obsidian://open?vault=A%26B&file=%E4%B8%AD%2F%23%20%2B%25"
    );
}

fn urlencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn model_account(endpoint: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("llm-{:x}", Sha256::digest(endpoint.as_bytes()))
}
/// 在线模型 API Key 存系统钥匙串（D-002 keychain），只写不读回明文。
#[tauri::command]
pub fn model_key_set(key: String, endpoint: String) -> Result<(), String> {
    let entry = keyring::Entry::new("com.cheersai.note", &model_account(&endpoint))
        .map_err(|e| e.to_string())?;
    if key.trim().is_empty() {
        let _ = entry.delete_credential();
        return Ok(());
    }
    entry.set_password(&key).map_err(|e| e.to_string())
}

/// 仅供后端读取用于出域调用，不返回给前端。
pub fn model_key_read(endpoint: &str) -> Option<String> {
    keyring::Entry::new("com.cheersai.note", &model_account(&endpoint))
        .ok()?
        .get_password()
        .ok()
}

/// 测试在线模型连通性（Q6 反馈）：HEAD/GET 端点，报告状态。
#[tauri::command]
pub fn model_test(endpoint: String) -> Result<String, String> {
    let parsed = url::Url::parse(endpoint.trim()).map_err(|_| "在线模型端点 URL 无效")?;
    if !cheersai_note_core::model::allowed_endpoint(&parsed) {
        return Err("端点须为 https 或 127.0.0.1".into());
    }
    let agent = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(std::time::Duration::from_secs(8))
        .build();
    match agent.get(&endpoint).call() {
        Ok(r) => Ok(format!("可达（HTTP {}）", r.status())),
        Err(ureq::Error::Status(code, _)) => {
            Ok(format!("可达（HTTP {}，鉴权/路径可能需调整）", code))
        }
        Err(e) => Err(format!("不可达：{e}")),
    }
}

/// 枚举系统已安装字体族（反馈：外观字体改为下拉选择）。
#[tauri::command]
pub fn list_fonts() -> Vec<String> {
    use std::process::Command;
    let mut set = std::collections::BTreeSet::new();
    if let Ok(o) = Command::new("fc-list").arg(":family").output() {
        if o.status.success() {
            for line in String::from_utf8_lossy(&o.stdout).lines() {
                for fam in line.split(',') {
                    let f = fam.trim();
                    if !f.is_empty() {
                        set.insert(f.to_string());
                    }
                }
            }
        }
    }
    if set.is_empty() {
        // 回退：常见中英文字体
        for f in [
            "PingFang SC",
            "Songti SC",
            "Heiti SC",
            "STKaiti",
            "SF Pro",
            "Helvetica Neue",
            "Arial",
            "Georgia",
            "Times New Roman",
        ] {
            set.insert(f.into());
        }
    }
    set.into_iter().collect()
}

pub(crate) fn add_term_at(
    dir: &std::path::Path,
    term: String,
    category: String,
    target: &str,
    legacy: bool,
) -> Result<(), String> {
    let provider = super::privacy::provider_at(dir)?;
    if provider.cache_scope() != target {
        return Err("Vault 地址已变化".into());
    }
    let url = super::dictionary::term_url(target, legacy)?;
    let body = serde_json::json!({ "term": term, "category": if category.is_empty() { "note-global" } else { &category }, "description": "由 CheersAI Note 选区添加" });
    let agent = ureq::AgentBuilder::new()
        .try_proxy_from_env(false)
        .redirects(0)
        .timeout(std::time::Duration::from_secs(8))
        .build();
    let response = agent.post(&url).send_json(body).map_err(|e| match e {
        ureq::Error::Status(404 | 405, _) => crate::dictionary::UPGRADE,
        ureq::Error::Status(401 | 403, _) => "Vault 拒绝访问，请检查词库权限",
        ureq::Error::Status(409, _) => "Vault 词条冲突，请检查同名或停用项",
        _ => "写入 Vault 失败，请检查连接并重新核对词库",
    })?;
    if !(200..300).contains(&response.status()) {
        return Err("Vault 拒绝写入敏感词".into());
    }
    rotate_redaction_policy(dir)
}

pub(crate) fn rotate_redaction_policy(dir: &std::path::Path) -> Result<(), String> {
    use std::io::Write;
    let replace = || -> std::io::Result<()> {
        let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
        write!(tmp, "{}", uuid::Uuid::new_v4())?;
        tmp.as_file().sync_all()?;
        tmp.persist(dir.join("redaction-policy-id"))?;
        Ok(())
    };
    replace().map_err(|_| "变更已保存，但无法更新脱敏策略版本".to_owned())
}

#[test]
fn redaction_policy_replaces_uuid() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("redaction-policy-id");
    let rotate = || {
        rotate_redaction_policy(dir.path()).unwrap();
        let id = fs::read_to_string(&path).unwrap();
        let uuid = uuid::Uuid::parse_str(&id).unwrap();
        assert_eq!(uuid.get_version_num(), 4);
        uuid
    };
    assert_ne!(rotate(), rotate());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn sensitive_term_rotates_policy_only_on_success() {
    use std::io::{Read, Write};
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    fs::write(
        dir.join("vault-port"),
        server.local_addr().unwrap().to_string(),
    )
    .unwrap();
    let worker = std::thread::spawn(move || {
        for code in ["403 Forbidden", "201 Created"] {
            let (mut stream, _) = server.accept().unwrap();
            use std::io::{BufRead, BufReader};
            let mut reader = BufReader::new(&stream);
            let mut headers = String::new();
            while !headers.ends_with("\r\n\r\n") {
                assert!(reader.read_line(&mut headers).unwrap() > 0);
            }
            assert!(headers.starts_with("POST /api/v1/note/sensitive-terms "));
            let size: usize = headers
                .to_ascii_lowercase()
                .lines()
                .find_map(|line| line.strip_prefix("content-length:"))
                .unwrap()
                .trim()
                .parse()
                .unwrap();
            let mut body = vec![0; size];
            reader.read_exact(&mut body).unwrap();
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&body).unwrap()["term"],
                "fixture"
            );
            write!(
                stream,
                "HTTP/1.1 {code}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
        }
    });
    let add = || {
        add_term_at(
            dir,
            "fixture".into(),
            String::new(),
            &super::privacy::provider_at(dir).unwrap().cache_scope(),
            false,
        )
    };
    let path = dir.join("redaction-policy-id");
    assert!(add().is_err());
    assert!(!path.exists());
    add().unwrap();
    worker.join().unwrap();
    uuid::Uuid::parse_str(&fs::read_to_string(path).unwrap()).unwrap();
}
