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
) -> Result<(), String> {
    let s = store(&app, &privacy)?;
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
    use std::process::Command;
    let installed = {
        #[cfg(target_os = "macos")]
        {
            std::path::Path::new("/Applications/Obsidian.app").exists()
        }
        #[cfg(target_os = "windows")]
        {
            Command::new("where")
                .arg("Obsidian.exe")
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false)
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            Command::new("which")
                .arg("obsidian")
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false)
        }
    };
    if installed {
        let mut url = "obsidian://open".to_string();
        if let Some(v) = vault {
            url.push_str(&format!("?vault={}", urlencode(&v)));
        }
        if let Some(f) = file {
            let sep = if url.contains('?') { "&" } else { "?" };
            url.push_str(&format!("{sep}file={}", urlencode(&f)));
        }
        #[cfg(target_os = "macos")]
        let _ = Command::new("open").arg(&url).spawn();
        #[cfg(target_os = "windows")]
        let _ = Command::new("cmd").args(["/C", "start", "", &url]).spawn();
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let _ = Command::new("xdg-open").arg(&url).spawn();
        Ok("obsidian".into())
    } else {
        #[cfg(target_os = "macos")]
        let _ = Command::new("open")
            .arg("https://obsidian.md/download")
            .spawn();
        #[cfg(target_os = "windows")]
        let _ = Command::new("cmd")
            .args(["/C", "start", "", "https://obsidian.md/download"])
            .spawn();
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let _ = Command::new("xdg-open")
            .arg("https://obsidian.md/download")
            .spawn();
        Ok("download".into())
    }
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

/// 在线模型 API Key 存系统钥匙串（D-002 keychain），只写不读回明文。
#[tauri::command]
pub fn model_key_set(key: String) -> Result<(), String> {
    let entry =
        keyring::Entry::new("com.cheersai.note", "llm-api-key").map_err(|e| e.to_string())?;
    if key.trim().is_empty() {
        let _ = entry.delete_credential();
        return Ok(());
    }
    entry.set_password(&key).map_err(|e| e.to_string())
}

/// 仅供后端读取用于出域调用，不返回给前端。
pub fn model_key_read() -> Option<String> {
    keyring::Entry::new("com.cheersai.note", "llm-api-key")
        .ok()?
        .get_password()
        .ok()
}

#[tauri::command]
pub fn model_key_has() -> bool {
    model_key_read().is_some()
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

/// 把选中文字加入 Vault 敏感词库（反馈：预览选区浮窗「加入敏感词库」）。
#[tauri::command]
pub fn vault_add_sensitive_term(
    app: AppHandle,
    term: String,
    category: String,
) -> Result<(), String> {
    add_term_at(&root(&app)?, term, category)
}

fn add_term_at(dir: &std::path::Path, term: String, category: String) -> Result<(), String> {
    let provider = super::privacy::provider_at(dir)?;
    let url = format!("{}/api/v1/sensitive-terms", provider.cache_scope());
    let body = serde_json::json!({ "term": term, "category": if category.is_empty() { "note-global" } else { &category }, "description": "由 CheersAI Note 选区添加" });
    let agent = ureq::AgentBuilder::new()
        .try_proxy_from_env(false)
        .redirects(0)
        .timeout(std::time::Duration::from_secs(8))
        .build();
    let response = agent
        .post(&url)
        .send_json(body)
        .map_err(|e| format!("写入 Vault 失败：{e}"))?;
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
            assert!(headers.starts_with("POST /api/v1/sensitive-terms "));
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
    let add = || add_term_at(dir, "fixture".into(), String::new());
    let path = dir.join("redaction-policy-id");
    assert!(add().is_err());
    assert!(!path.exists());
    add().unwrap();
    worker.join().unwrap();
    uuid::Uuid::parse_str(&fs::read_to_string(path).unwrap()).unwrap();
}
