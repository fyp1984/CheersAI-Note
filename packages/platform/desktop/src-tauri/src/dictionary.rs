//! Local entries are an encrypted staging list. Vault alone performs redaction.
use crate::{ai::root, privacy::PrivacyState};
use cheersai_note_core::kernel_zero::CryptoVault;
use serde::{Deserialize, Serialize};
use std::{io::Read, path::Path, sync::Mutex, time::Duration};
use tauri::{AppHandle, State};
type Res<T> = Result<T, String>;
static WRITE: Mutex<()> = Mutex::new(());
const CONTEXT: &[u8] = b"note-terms-v1";
#[derive(Serialize, Deserialize, Clone, Default)]
struct Book {
    terms: Vec<String>,
    synced: Option<String>,
}
fn load(dir: &Path, key: &CryptoVault) -> Res<Book> {
    let p = dir.join("terms.cn01");
    if !p.try_exists().map_err(|_| "Vault 本机词库不可读")? {
        return Ok(Book::default());
    }
    let raw = key
        .read(&p, CONTEXT)
        .map_err(|_| "Vault 本机词库解密失败")?;
    serde_json::from_slice(&raw).map_err(|_| "Vault 本机词库格式错误".into())
}
fn save(dir: &Path, key: &CryptoVault, b: &Book) -> Res<()> {
    let raw = zeroize::Zeroizing::new(serde_json::to_vec(b).map_err(|_| "无法编码词库")?);
    crate::settings::rotate_redaction_policy(dir)?;
    key.save(&dir.join("terms.cn01"), CONTEXT, &raw)
        .map_err(|_| "无法保存加密词库".into())
}
// The security panel displays the recording/storage access lock. Reuse its
// already unlocked key rather than depending on opening model settings first.
pub(crate) fn key(s: &PrivacyState) -> Res<CryptoVault> {
    Ok(CryptoVault::unlock(s.recording()?.clone_key()))
}
fn edit(dir: &Path, k: &CryptoVault, term: String, remove: bool) -> Res<()> {
    let _lock = WRITE.lock().map_err(|_| "词库繁忙")?;
    let mut book = load(dir, k)?;
    let t = term.trim();
    if t.is_empty() || t.chars().count() > 199 || t.chars().any(char::is_control) {
        return Err("请添加 1 至 199 字的单行词条".into());
    }
    if remove {
        book.terms.retain(|s| s != t)
    } else if !book.terms.iter().any(|s| s == t) {
        if book.terms.len() >= 2000 {
            return Err("本机词库已满".into());
        }
        book.terms.push(t.to_owned());
        book.synced = None;
    } else {
        return Ok(());
    }
    save(dir, k, &book)
}
#[tauri::command]
pub fn vault_add_sensitive_term(
    app: AppHandle,
    s: State<'_, PrivacyState>,
    term: String,
) -> Res<()> {
    edit(&root(&app)?, &key(&s)?, term, false)
}
#[tauri::command]
pub fn remove_term(app: AppHandle, s: State<'_, PrivacyState>, term: String) -> Res<()> {
    edit(&root(&app)?, &key(&s)?, term, true)
}
#[tauri::command]
pub fn local_terms(app: AppHandle, s: State<'_, PrivacyState>) -> Res<(Vec<String>, bool)> {
    let dir = root(&app)?;
    let book = load(&dir, &key(&s)?)?;
    let synced = book.terms.is_empty()
        || book.synced.is_some()
            && book.synced
                == crate::privacy::provider_at(&dir)
                    .ok()
                    .map(|p| p.cache_scope());
    Ok((book.terms, synced))
}
#[derive(Deserialize, Serialize)]
pub struct Term {
    term: String,
    category: String,
    enabled: bool,
}
#[derive(Deserialize)]
struct List {
    terms: Vec<Term>,
}
pub(crate) const UPGRADE: &str =
    "Vault 缺少 Note 词库接口，请备份词库并升级运行服务，启用 Note 接口后重新检测";

fn read_remote(target: &str, legacy: bool) -> Res<Vec<Term>> {
    let url = term_url(target, legacy)?;
    let r = ureq::AgentBuilder::new()
        .try_proxy_from_env(false)
        .redirects(0)
        .timeout(Duration::from_secs(8))
        .build()
        .get(&url)
        .call()
        .map_err(|e| match e {
            ureq::Error::Status(404 | 405, _) => UPGRADE,
            _ => "Vault 无法读取词库，请检查服务版本、证书及访问权限",
        })?;
    if r.status() != 200 {
        return Err("Vault 词库响应异常，请检查地址，禁止重定向".into());
    }
    let mut bytes = zeroize::Zeroizing::new(Vec::new());
    r.into_reader()
        .take(4194305)
        .read_to_end(&mut bytes)
        .map_err(|_| "Vault 读取失败")?;
    if bytes.len() > 4194304 {
        return Err("Vault 词库超过 4 MiB".into());
    }
    let list: List =
        serde_json::from_slice(&bytes).map_err(|_| "Vault 返回的词库无效或超过 4 MiB")?;
    Ok(list.terms)
}
// Only a positive Note v1 probe on an explicit loopback socket can use
// the legacy API. Never downgrade an HTTPS gateway or retry a failed POST.
pub(crate) fn term_url(target: &str, legacy: bool) -> Res<String> {
    if legacy {
        let local = target
            .strip_prefix("http://127.0.0.1:")
            .and_then(|v| v.parse::<u16>().ok())
            .is_some_and(|p| p > 0);
        if !local {
            return Err(UPGRADE.into());
        }
        Ok(format!("{target}/api/v1/sensitive-terms"))
    } else {
        Ok(format!("{target}/api/v1/note/sensitive-terms"))
    }
}
fn legacy_api(dir: &Path, target: &str) -> Res<bool> {
    checked(dir, target)?;
    let provider = crate::privacy::provider_at(dir)?;
    if provider.cache_scope() != target {
        return Err("Vault 地址已变化".into());
    }
    let legacy = provider
        .dictionary_version()
        .map_err(|_| "Vault 脱敏接口不可用，请重新检测")?
        .is_none();
    term_url(target, legacy)?;
    Ok(legacy)
}
fn checked(dir: &Path, target: &str) -> Res<()> {
    if crate::privacy::provider_at(dir)?.cache_scope() != target {
        return Err("Vault 地址已改变，请重新检测".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn vault_terms(
    app: AppHandle,
    s: State<'_, PrivacyState>,
    target: String,
    query: String,
) -> Res<(usize, Vec<Term>)> {
    let dir = root(&app)?;
    let _ = key(&s)?;
    tauri::async_runtime::spawn_blocking(move || {
        let legacy = legacy_api(&dir, &target)?;
        let q = query.trim().to_lowercase();
        let mut rows = read_remote(&target, legacy)?;
        rows.retain(|row| row.term.to_lowercase().contains(&q));
        let n = rows.len();
        rows.truncate(100);
        Ok((n, rows))
    })
    .await
    .map_err(|_| "Vault 读取失败")?
}
fn synced(terms: &[String], rows: &[Term]) -> bool {
    let enabled: std::collections::HashSet<&str> = rows
        .iter()
        .filter(|r| r.enabled)
        .map(|r| r.term.as_str())
        .collect();
    terms.iter().all(|t| enabled.contains(t.as_str()))
}
pub fn preflight(dir: &Path, k: &CryptoVault) -> Res<()> {
    let b = load(dir, k)?;
    if b.terms.is_empty() {
        return Ok(());
    }
    let target = crate::privacy::provider_at(dir)?.cache_scope();
    let pending = "Vault 有本地词条尚未同步或已停用，请检查安全管理 → 脱敏词库";
    if b.synced.as_deref() != Some(&target) {
        return Err(pending.into());
    }
    let legacy = legacy_api(dir, &target)?;
    if !synced(&b.terms, &read_remote(&target, legacy)?) {
        return Err(pending.into());
    }
    Ok(())
}
fn push(dir: &Path, k: &CryptoVault, target: &str) -> Res<usize> {
    let legacy = legacy_api(dir, target)?;
    let before = load(dir, k)?;
    let rows = read_remote(target, legacy)?;
    if rows
        .iter()
        .any(|r| !r.enabled && before.terms.contains(&r.term))
    {
        return Err("Vault 中有同名停用项，请在敏感词库中核对后再推送".into());
    }
    let mut added = 0;
    for term in &before.terms {
        if rows.iter().any(|r| r.term == *term && r.enabled) {
            continue;
        }
        checked(dir, target)?;
        crate::settings::add_term_at(dir, term.clone(), "note-global".into(), target, legacy)?;
        added += 1;
    }
    if !synced(&before.terms, &read_remote(target, legacy)?) {
        return Err("Vault 未确认全部词条，请检查停用项后重试".into());
    }
    let _lock = WRITE.lock().map_err(|_| "词库繁忙")?;
    checked(dir, target)?;
    let mut b = load(dir, k)?;
    if b.terms != before.terms {
        return Err("推送期间词库发生变化，请重新推送".into());
    }
    b.synced = Some(target.to_owned());
    save(dir, k, &b)?;
    Ok(added)
}
#[tauri::command]
pub async fn push_terms(app: AppHandle, s: State<'_, PrivacyState>, target: String) -> Res<usize> {
    let dir = root(&app)?;
    let k = key(&s)?;
    tauri::async_runtime::spawn_blocking(move || push(&dir, &k, &target))
        .await
        .map_err(|_| "Vault 推送异常")?
}
#[tauri::command]
pub fn resource_link(name: String) -> Res<()> {
    let url = match name.as_str() {
        "speech" => "https://sso.cheersai.cloud/static/note/rc18/speech-v1.zip",
        "vault" => "https://github.com/fyp1984/CheersAI-Vault/releases",
        "advanced" => "https://sso.cheersai.cloud/static/note/rc18/components.html",
        _ => return Err("未知资源".into()),
    };
    crate::login::open_browser(&url.parse().map_err(|_| "URL")?)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_runtime_requires_a_readable_local_dictionary() {
        use std::io::{BufRead, BufReader, Write};
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = server.local_addr().unwrap();
        std::fs::write(dir.join("vault-port"), address.to_string()).unwrap();
        let worker = std::thread::spawn(move || {
            let (mut stream, _) = server.accept().unwrap();
            let mut reader = BufReader::new(&stream);
            let mut headers = String::new();
            while !headers.ends_with("\r\n\r\n") {
                assert!(reader.read_line(&mut headers).unwrap() > 0);
            }
            assert!(headers.starts_with("GET /api/v1/note/redaction "));
            let body = r#"{"protocol":"cheersai-vault-note-v1"}"#;
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        });
        let key = CryptoVault::unlock(CryptoVault::generate_key());
        edit(dir, &key, "fixture".into(), false).unwrap();
        assert!(push(dir, &key, &format!("http://{address}")).is_err());
        assert!(term_url("https://192.168.0.2:15483", true).is_err());
        assert!(term_url("http://127.0.0.1:15483@other", true).is_err());
        worker.join().unwrap();
        assert!(load(dir, &key).unwrap().synced.is_none());
        assert!(preflight(dir, &key).is_err());
    }

    #[test]
    fn encrypted_local_terms() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let k = CryptoVault::unlock(CryptoVault::generate_key());
        for _ in 0..2 {
            edit(dir, &k, "秘密样例".into(), false).unwrap();
        }
        assert_eq!(load(dir, &k).unwrap().terms.len(), 1);
        assert!(
            !String::from_utf8_lossy(&std::fs::read(dir.join("terms.cn01")).unwrap())
                .contains("秘密样例")
        );
        assert!(preflight(dir, &k).is_err());
        edit(dir, &k, "秘密样例".into(), true).unwrap();
        preflight(dir, &k).unwrap();
    }
    #[test]
    #[ignore = "isolated Vault runtime required"]
    fn vault_roundtrip() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let k = CryptoVault::unlock(CryptoVault::generate_key());
        let port = std::env::var("NOTE_TEST_PORT").unwrap();
        std::fs::write(dir.join("vault-port"), &port).unwrap();
        let url = format!("http://127.0.0.1:{port}");
        let provider = crate::privacy::provider_at(dir).unwrap();
        let version = provider.dictionary_version().unwrap();
        edit(dir, &k, "海蓝演示项目".into(), false).unwrap();
        assert!(preflight(dir, &k).is_err());
        assert!(push(dir, &k, "http://127.0.0.1:1").is_err());
        assert_eq!(push(dir, &k, &url).unwrap(), 1);
        assert_eq!(push(dir, &k, &url).unwrap(), 0);
        preflight(dir, &k).unwrap();
        if version.is_some() {
            assert_ne!(provider.dictionary_version().unwrap(), version)
        }
        println!(
            "dictionary interface: {}",
            if version.is_none() {
                "legacy localhost"
            } else {
                "versioned"
            }
        );
        let result: serde_json::Value = ureq::post(&format!("{url}/api/v1/note/redaction"))
            .send_json(serde_json::json!({"text":"启动海蓝演示项目"}))
            .unwrap()
            .into_json()
            .unwrap();
        assert!(!result["text"].as_str().unwrap().contains("海蓝演示项目"));
        println!("PASS encrypted staging, wrong destination rejected, push 1, retry 0, readback and redaction verified");
    }
}
