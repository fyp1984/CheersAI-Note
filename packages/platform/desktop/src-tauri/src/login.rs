//! System browser + authorization code and S256. No provider secrets or tokens in IPC.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use cheersai_note_core::kernel_zero::CryptoVault;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};
use url::Url;
use zeroize::Zeroizing;
const CALLBACK: &str = "http://127.0.0.1:38471/callback";
const DEFAULT_URL: &str = "https://sso.cheersai.cloud";
type Res<T> = Result<T, String>;
#[derive(Default)]
pub struct Auth {
    serial: Mutex<Option<Account>>,
    busy: AtomicBool,
    generation: AtomicU64,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Config {
    url: String,
    client_id: String,
    wechat: String,
    github: String,
    #[serde(default)]
    redirect_uri: String,
}
#[derive(Clone, Serialize, Default)]
pub struct Account {
    kind: String,
    display_name: Option<String>,
    method: Option<String>,
    expires_at: Option<u64>,
    bio: String,
    created_at: Option<String>,
    last_login_at: Option<String>,
    revision: String,
    #[serde(skip)]
    subject: String,
    #[serde(skip)]
    bearer: Option<std::sync::Arc<Zeroizing<String>>>,
}
fn anonymous() -> Account {
    Account {
        kind: "anonymous".into(),
        ..Default::default()
    }
}
fn time() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
impl Config {
    fn validate(mut self) -> Res<Self> {
        let u = Url::parse(self.url.trim()).map_err(|_| "INVALID_URL")?;
        if !(u.scheme() == "https" || u.scheme() == "http" && u.host_str() == Some("127.0.0.1"))
            || u.host_str().is_none()
            || u.path() != "/"
            || u.query().is_some()
            || u.fragment().is_some()
            || !u.username().is_empty()
            || u.password().is_some()
        {
            return Err("INVALID_URL".into());
        }
        self.url = u.origin().ascii_serialization();
        self.redirect_uri = CALLBACK.into();
        let valid = |s: &str| {
            !s.is_empty()
                && s.len() <= 128
                && s.chars().all(|c| c.is_alphanumeric() || "._-".contains(c))
        };
        if !valid(&self.client_id) {
            return Err("INVALID_CLIENT".into());
        }
        if !valid(&self.github) || !valid(&self.wechat) || self.github == self.wechat {
            return Err("INVALID_PROVIDER".into());
        }
        Ok(self)
    }
    fn key(&self) -> Res<keyring::Entry> {
        let label = format!(
            "note-login-{:x}",
            Sha256::digest(format!("{}|{}", self.url, self.client_id))
        );
        keyring::Entry::new("com.cheersai.note", &label).map_err(|_| "KEYCHAIN".into())
    }
    fn authorization(&self, method: &str, state: &str, verifier: &str, redirect: &str) -> Res<Url> {
        let mut url =
            Url::parse(&format!("{}/login/oauth/authorize", self.url)).map_err(|_| "CONFIG")?;
        let challenge = B64.encode(Sha256::digest(verifier.as_bytes()));
        url.query_pairs_mut().extend_pairs([
            ("client_id", self.client_id.as_str()),
            ("redirect_uri", redirect),
            ("response_type", "code"),
            ("prompt", "login"),
            ("scope", "openid profile"),
            ("state", state),
            ("code_challenge_method", "S256"),
            ("code_challenge", &challenge),
        ]);
        match method {
            "wechat" => {
                url.query_pairs_mut()
                    .append_pair("provider_hint", &self.wechat);
            }
            "github" => {
                url.query_pairs_mut()
                    .append_pair("provider_hint", &self.github);
            }
            "phone" => return Err("PHONE_UNAVAILABLE".into()),
            _ => return Err("INVALID_PROVIDER".into()),
        }
        Ok(url)
    }
}
fn configured() -> Res<Config> {
    Config {
        url: DEFAULT_URL.into(),
        client_id: "bcf74f09e155e9a19af0".into(),
        wechat: "WeChat".into(),
        github: "GitHub".into(),
        redirect_uri: CALLBACK.into(),
    }
    .validate()
}
fn clear(app: &AppHandle, c: &Config) -> Res<()> {
    let entry = c.key()?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => {}
        Err(_) => return Err("KEYCHAIN".into()),
    }
    let dir = crate::ai::root(app)?.join("note-sessions");
    if let Ok(entries) = std::fs::read_dir(dir) {
        for f in entries.flatten() {
            if f.path().extension().is_some_and(|e| e == "cn01") {
                let _ = std::fs::remove_file(f.path());
            }
        }
    }
    Ok(())
}
fn client() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .redirects(0)
        .try_proxy_from_env(false)
        .timeout(Duration::from_secs(12))
        .build()
}
fn decode<T: serde::de::DeserializeOwned>(
    r: Result<ureq::Response, ureq::Error>,
    err: &str,
) -> Res<T> {
    let res = match r {
        Ok(res) if res.status() == 200 => res,
        Err(ureq::Error::Transport(_)) | Err(ureq::Error::Status(429 | 500..=599, _)) => {
            return Err("UNAVAILABLE".into())
        }
        _ => return Err(err.into()),
    };
    let mut b = Zeroizing::new(Vec::new());
    res.into_reader()
        .take(131073)
        .read_to_end(&mut b)
        .map_err(|_| "UNAVAILABLE")?;
    if b.len() > 131072 {
        return Err(err.into());
    }
    serde_json::from_slice(&b).map_err(|_| err.into())
}
fn discover(c: &Config) -> Res<()> {
    let d: serde_json::Value = decode(
        client()
            .get(&format!("{}/.well-known/openid-configuration", c.url))
            .call(),
        "UNAVAILABLE",
    )?;
    for (k, path) in [
        ("issuer", ""),
        ("authorization_endpoint", "/login/oauth/authorize"),
        ("token_endpoint", "/api/login/oauth/access_token"),
        ("userinfo_endpoint", "/api/userinfo"),
    ] {
        if d[k] != format!("{}{}", c.url, path) {
            return Err("CONFIG".into());
        }
    }
    if !d["code_challenge_methods_supported"]
        .as_array()
        .is_some_and(|v| v.iter().any(|i| i == "S256"))
    {
        return Err("CONFIG".into());
    }
    Ok(())
}
#[derive(Deserialize)]
struct Token {
    access_token: String,
    #[serde(default)]
    refresh_token: String,
    expires_in: u64,
}
#[derive(Deserialize)]
struct Profile {
    sub: String,
    iss: String,
    aud: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    preferred_username: String,
}
#[derive(Serialize, Deserialize)]
struct Saved {
    method: String,
    refresh: String,
    sub: String,
}
fn tokens(c: &Config, flow: &[(&str, &str)]) -> Res<Token> {
    let mut args = vec![("client_id", c.client_id.as_str())];
    args.extend_from_slice(flow);
    let body: serde_json::Value = decode(
        client()
            .post(&format!("{}/api/login/oauth/access_token", c.url))
            .send_form(&args),
        "EXCHANGE",
    )?;
    if body.get("error").and_then(|v| v.as_str()) == Some("invalid_grant") {
        return Err("EXCHANGE".into());
    }
    let t: Token = serde_json::from_value(body).map_err(|_| "EXCHANGE")?;
    if t.expires_in == 0
        || t.access_token.is_empty()
        || t.access_token.chars().any(|c| c.is_control())
    {
        return Err("EXCHANGE".into());
    }
    Ok(t)
}
fn identify(c: &Config, t: &Token, method: &str) -> Res<(Account, String)> {
    let u: Profile = decode(
        client()
            .get(&format!("{}/api/userinfo", c.url))
            .set("Authorization", &format!("Bearer {}", t.access_token))
            .call(),
        "ACCOUNT",
    )?;
    if u.sub.is_empty() || u.iss != c.url || u.aud != c.client_id {
        return Err("ACCOUNT".into());
    }
    let name = if u.name.is_empty() {
        u.preferred_username
    } else {
        u.name
    };
    let display_name =
        if name.contains('@') || name.chars().filter(char::is_ascii_digit).count() >= 7 {
            Some(format!("{}***", name.chars().next().unwrap_or('*')))
        } else {
            Some(name.chars().filter(|c| !c.is_control()).take(64).collect())
        };
    Ok((
        Account {
            kind: "authenticated".into(),
            display_name,
            method: Some(method.into()),
            expires_at: Some(time().saturating_add(t.expires_in)),
            subject: u.sub.clone(),
            bearer: Some(std::sync::Arc::new(Zeroizing::new(t.access_token.clone()))),
            ..Account::default()
        },
        u.sub,
    ))
}
fn seal(dir: &std::path::Path, saved: &Saved) -> Res<String> {
    let id = uuid::Uuid::new_v4();
    let key = CryptoVault::generate_key();
    let pointer = format!("v2:{id}:{}", B64.encode(key.as_slice()));
    let data = Zeroizing::new(serde_json::to_vec(saved).map_err(|_| "KEYCHAIN")?);
    CryptoVault::unlock(key)
        .save(&dir.join(format!("{id}.cn01")), id.as_bytes(), &data)
        .map_err(|_| "KEYCHAIN")?;
    Ok(pointer)
}
fn unseal(dir: &std::path::Path, raw: &str) -> Res<Saved> {
    if !raw.starts_with("v2:") {
        return serde_json::from_str(raw).map_err(|_| "KEYCHAIN".into());
    }
    let (id, vault) = session_vault(raw)?;
    let data = vault
        .read(&dir.join(format!("{id}.cn01")), id.as_bytes())
        .map_err(|_| "KEYCHAIN")?;
    serde_json::from_slice(&data).map_err(|_| "KEYCHAIN".into())
}
fn session_vault(raw: &str) -> Res<(uuid::Uuid, CryptoVault)> {
    let (id, key) = raw
        .strip_prefix("v2:")
        .ok_or("KEYCHAIN")?
        .split_once(':')
        .ok_or("KEYCHAIN")?;
    let id = uuid::Uuid::parse_str(id).map_err(|_| "KEYCHAIN")?;
    let bytes = Zeroizing::new(B64.decode(key).map_err(|_| "KEYCHAIN")?);
    let key: [u8; 32] = bytes.as_slice().try_into().map_err(|_| "KEYCHAIN")?;
    Ok((id, CryptoVault::unlock(Zeroizing::new(key))))
}

// Rotation keeps the existing Keychain item. CryptoVault writes a fresh nonce
// and atomically replaces only the authenticated ciphertext.
fn rotate_session(dir: &std::path::Path, raw: &str, saved: &Saved) -> Res<()> {
    let (id, vault) = session_vault(raw)?;
    let data = Zeroizing::new(serde_json::to_vec(saved).map_err(|_| "KEYCHAIN")?);
    vault
        .save(&dir.join(format!("{id}.cn01")), id.as_bytes(), &data)
        .map_err(|_| "KEYCHAIN".into())
}

fn persist(app: &AppHandle, c: &Config, method: String, refresh: String, sub: String) -> Res<()> {
    if refresh.is_empty() {
        return clear(app, c);
    }
    let dir = crate::ai::root(app)?.join("note-sessions");
    let pointer = Zeroizing::new(seal(
        &dir,
        &Saved {
            method,
            refresh,
            sub,
        },
    )?);
    let entry = c.key()?;
    entry.set_password(&pointer).map_err(|_| "KEYCHAIN")?;
    let current = format!("{}.cn01", &pointer[3..39]);
    if let Ok(files) = std::fs::read_dir(&dir) {
        for f in files.flatten() {
            if f.path().extension().is_some_and(|e| e == "cn01")
                && f.file_name() != current.as_str()
                && f.metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.elapsed().ok())
                    .is_some_and(|age| age.as_secs() > 86400)
            {
                let _ = std::fs::remove_file(f.path());
            }
        }
    }
    Ok(())
}
#[derive(Deserialize)]
struct Details {
    sub: String,
    display_name: String,
    bio: String,
    created_at: String,
    last_login_at: Option<String>,
    revision: String,
}
fn fetch_profile(
    c: &Config,
    a: &Account,
    change: Option<(String, String, String)>,
) -> Res<Account> {
    let bearer = a.bearer.as_ref().ok_or("SESSION")?;
    let url = format!("{}/api/note-profile", c.url);
    let auth = format!("Bearer {}", bearer.as_str());
    let agent = client();
    let r = if let Some((name, bio, rev)) = change {
        if !(1..=40).contains(&name.trim().chars().count())
            || name.chars().any(char::is_control)
            || bio.chars().count() > 100
        {
            return Err("PROFILE_INVALID".into());
        }
        if rev.is_empty() || rev != a.revision {
            return Err("CONFLICT".into());
        }
        agent
            .post(&url)
            .set("Authorization", &auth)
            .send_json(serde_json::json!({"display_name":name.trim(),"bio":bio,"revision":rev}))
    } else {
        agent.get(&url).set("Authorization", &auth).call()
    };
    let d: Details = match r {
        Err(ureq::Error::Status(409, _)) => return Err("CONFLICT".into()),
        Err(ureq::Error::Status(401 | 403, _)) => return Err("SESSION".into()),
        Err(ureq::Error::Status(400, _)) => return Err("PROFILE_INVALID".into()),
        other => decode(other, "PROFILE_UNAVAILABLE")?,
    };
    if d.sub != a.subject || d.revision.is_empty() {
        return Err("SESSION".into());
    }
    Ok(Account {
        display_name: Some(d.display_name),
        bio: d.bio,
        created_at: Some(d.created_at),
        last_login_at: d.last_login_at,
        revision: d.revision,
        ..a.clone()
    })
}
async fn profile_action(app: AppHandle, change: Option<(String, String, String)>) -> Res<Account> {
    let before = login_state(app.clone()).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Auth>();
        let mut slot = state.serial.lock().map_err(|_| "BUSY")?;
        let a = slot.as_ref().ok_or("SESSION")?;
        if a.subject.is_empty() || a.subject != before.subject {
            return Err("SESSION".into());
        }
        let cfg = configured()?;
        let updated = match fetch_profile(&cfg, a, change) {
            Err(e) if e == "SESSION" => {
                *slot = Some(anonymous());
                clear(&app, &cfg)?;
                return Err(e);
            }
            result => result?,
        };
        *slot = Some(updated.clone());
        Ok(updated)
    })
    .await
    .map_err(|_| "PROFILE_UNAVAILABLE")?
}
#[tauri::command]
pub async fn login_profile(app: AppHandle) -> Res<Account> {
    profile_action(app, None).await
}
#[tauri::command]
pub async fn login_update(
    app: AppHandle,
    display_name: String,
    bio: String,
    revision: String,
) -> Res<Account> {
    profile_action(app, Some((display_name, bio, revision))).await
}
#[tauri::command]
pub async fn login_state(app: AppHandle) -> Res<Account> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Auth>();
        let mut slot = state.serial.lock().map_err(|_| "BUSY")?;
        if let Some(a) = slot.as_ref() {
            if a.kind == "anonymous" || a.expires_at.unwrap_or(0) > time() + 30 {
                return Ok(a.clone());
            }
        }
        let Ok(c) = configured() else {
            return Ok(anonymous());
        };
        let raw = match c.key()?.get_password() {
            Ok(s) => Zeroizing::new(s),
            Err(keyring::Error::NoEntry) => {
                *slot = Some(anonymous());
                return Ok(anonymous());
            }
            Err(_) => return Err("KEYCHAIN".into()),
        };
        let saved = unseal(&crate::ai::root(&app)?.join("note-sessions"), &raw)?;
        let t = match tokens(
            &c,
            &[
                ("grant_type", "refresh_token"),
                ("refresh_token", &saved.refresh),
            ],
        ) {
            Ok(t) => t,
            Err(e) if e == "EXCHANGE" => {
                clear(&app, &c)?;
                *slot = Some(anonymous());
                return Ok(anonymous());
            }
            Err(e) => return Err(e),
        };
        if !t.refresh_token.is_empty() && t.refresh_token != saved.refresh {
            if raw.starts_with("v2:") {
                rotate_session(
                    &crate::ai::root(&app)?.join("note-sessions"),
                    &raw,
                    &Saved {
                        method: saved.method.clone(),
                        refresh: t.refresh_token.clone(),
                        sub: saved.sub.clone(),
                    },
                )?;
            } else {
                persist(
                    &app,
                    &c,
                    saved.method.clone(),
                    t.refresh_token.clone(),
                    saved.sub.clone(),
                )?
            }
        }
        let (a, sub) = identify(&c, &t, &saved.method)?;
        if sub != saved.sub {
            return Err("ACCOUNT".into());
        }
        let a = fetch_profile(&c, &a, None).unwrap_or(a);
        *slot = Some(a.clone());
        Ok(a)
    })
    .await
    .map_err(|_| "UNAVAILABLE")?
}
fn random() -> String {
    let mut data = Vec::new();
    for _ in 0..3 {
        data.extend_from_slice(uuid::Uuid::new_v4().as_bytes())
    }
    B64.encode(data)
}
pub(crate) fn open_browser(url: &Url) -> Res<()> {
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("/usr/bin/open")
        .arg(url.as_str())
        .status();
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("rundll32.exe")
        .arg("url.dll,FileProtocolHandler")
        .arg(url.as_str())
        .status();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let result = std::process::Command::new("xdg-open")
        .arg(url.as_str())
        .status();
    if result.is_ok_and(|v| v.success()) {
        Ok(())
    } else {
        Err("BROWSER".into())
    }
}
fn parse_callback(target: &str, state: &str) -> Res<String> {
    if !target.starts_with("/callback?") {
        return Err("DENIED".into());
    }
    let u = Url::parse(&format!("http://127.0.0.1{target}")).map_err(|_| "DENIED")?;
    let items: Vec<_> = u.query_pairs().collect();
    let one = |key: &str| {
        let mut it = items.iter().filter(|(k, _)| k == key);
        let item = it.next()?.1.to_string();
        if it.next().is_some() {
            None
        } else {
            Some(item)
        }
    };
    if one("state").as_deref() != Some(state) || items.iter().any(|(k, _)| k == "error") {
        return Err("DENIED".into());
    }
    one("code")
        .filter(|s| {
            !s.is_empty()
                && s.len() <= 4096
                && !s.chars().any(char::is_whitespace)
                && !matches!(s.as_str(), "undefined" | "null")
        })
        .ok_or("DENIED".into())
}
fn receipt(mut stream: TcpStream, ok: bool) {
    let text = if ok {
        "已登录 CheersAI Note。请返回客户端，可关闭此页面。<br>Signed in. Return to CheersAI Note."
    } else {
        "登录未完成，请返回 CheersAI Note 重试。<br>Sign-in did not complete."
    };
    let body = format!(
        r#"<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>CheersAI Note</title><meta name="viewport" content="width=device-width"><style>body{{background:#f4f7fb;color:#14243a;font:17px/1.8 system-ui;text-align:center;padding:12vh 1rem}}main{{margin:auto;background:white;padding:2rem;border-radius:16px;max-width:520px}}h1{{color:#2055da;font-size:24px}}</style><main><h1>CheersAI Note</h1><p>{text}</p></main><script>history.replaceState(null,"","/callback")</script></html>"#
    );
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    let _=write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body);
}
fn callback(
    listener: TcpListener,
    state: &str,
    valid: impl Fn() -> bool,
) -> Res<(String, TcpStream)> {
    listener.set_nonblocking(true).map_err(|_| "PORT")?;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(180) {
        if !valid() {
            return Err("CANCELLED".into());
        }
        let (stream, _) = match listener.accept() {
            Ok(pair) => pair,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(80));
                continue;
            }
            Err(_) => return Err("PORT".into()),
        };
        stream.set_nonblocking(false).map_err(|_| "PORT")?;
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .map_err(|_| "PORT")?;
        let mut buf = String::new();
        if BufReader::new(&stream)
            .take(8192)
            .read_line(&mut buf)
            .is_err()
        {
            continue;
        }
        let Some(target) = buf
            .strip_prefix("GET ")
            .and_then(|s| s.split_once(' '))
            .map(|v| v.0)
        else {
            continue;
        };
        if !target.starts_with("/callback?") {
            continue;
        }
        match parse_callback(target, state) {
            Ok(code) => return Ok((code, stream)),
            Err(e) => {
                receipt(stream, false);
                let matched =
                    url::form_urlencoded::parse(target.trim_start_matches("/callback?").as_bytes())
                        .any(|(k, v)| k == "state" && v == state);
                if matched {
                    return Err(e);
                }
            }
        }
    }
    Err("TIMEOUT".into())
}
#[tauri::command]
pub async fn login_start(app: AppHandle, method: String) -> Res<Account> {
    if method == "phone" {
        return Err("PHONE_UNAVAILABLE".into());
    }
    let state = app.state::<Auth>();
    if state.busy.swap(true, Ordering::SeqCst) {
        return Err("BUSY".into());
    }
    let attempt = state.generation.load(Ordering::SeqCst);
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Auth>();
        struct Reset<'a>(&'a AtomicBool);
        impl Drop for Reset<'_> {
            fn drop(&mut self) {
                self.0.store(false, Ordering::SeqCst)
            }
        }
        let _reset = Reset(&state.busy);
        let valid = || state.generation.load(Ordering::SeqCst) == attempt;
        let c = configured()?;
        discover(&c)?;
        if !valid() {
            return Err("CANCELLED".into());
        }
        let listener = TcpListener::bind("127.0.0.1:38471").map_err(|_| "PORT")?;
        let verifier = Zeroizing::new(random());
        let nonce = random();
        open_browser(&c.authorization(&method, &nonce, &verifier, CALLBACK)?)?;
        let (code, stream) = callback(listener, &nonce, valid)?;
        let outcome = (|| -> Res<Account> {
            if !valid() {
                return Err("CANCELLED".into());
            }
            let t = tokens(
                &c,
                &[
                    ("grant_type", "authorization_code"),
                    ("code", &code),
                    ("code_verifier", &verifier),
                    ("redirect_uri", CALLBACK),
                ],
            )?;
            let (a, sub) = identify(&c, &t, &method)?;
            let a = fetch_profile(&c, &a, None).unwrap_or(a);
            let mut slot = state.serial.lock().map_err(|_| "BUSY")?;
            if !valid() {
                return Err("CANCELLED".into());
            }
            persist(&app, &c, method, t.refresh_token, sub)?;
            *slot = Some(a.clone());
            Ok(a)
        })();
        receipt(stream, outcome.is_ok());
        if outcome.is_ok() {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
        outcome
    })
    .await
    .map_err(|_| "UNAVAILABLE")?
}
#[tauri::command]
pub fn login_cancel(state: tauri::State<'_, Auth>) {
    state.generation.fetch_add(1, Ordering::SeqCst);
}
#[tauri::command]
pub fn login_logout(app: AppHandle) -> Res<Account> {
    let state = app.state::<Auth>();
    state.generation.fetch_add(1, Ordering::SeqCst);
    let mut slot = state.serial.try_lock().map_err(|_| "BUSY")?;
    if let Ok(c) = configured() {
        clear(&app, &c)?
    }
    *slot = Some(anonymous());
    Ok(anonymous())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpStream;
    fn config(host: &str) -> Config {
        Config {
            url: host.into(),
            client_id: "note-public".into(),
            wechat: "WeChat".into(),
            github: "GitHub".into(),
            redirect_uri: CALLBACK.into(),
        }
    }
    #[test]
    fn large_session_roundtrip() {
        let tmp = tempfile::tempdir().unwrap();
        let r = "sensitive-fixture".repeat(3000);
        let saved = Saved {
            method: "github".into(),
            sub: "fixture".into(),
            refresh: r.clone(),
        };
        let pointer = seal(tmp.path(), &saved).unwrap();
        assert!(pointer.len() < 128);
        let p = tmp.path().join(format!("{}.cn01", &pointer[3..39]));
        assert!(!String::from_utf8_lossy(&std::fs::read(&p).unwrap()).contains("sensitive-fixture"));
        assert_eq!(unseal(tmp.path(), &pointer).unwrap().refresh, r);
        let rotated = Saved {
            method: "github".into(),
            sub: "fixture".into(),
            refresh: "new-fixture".into(),
        };
        rotate_session(tmp.path(), &pointer, &rotated).unwrap();
        assert_eq!(unseal(tmp.path(), &pointer).unwrap().refresh, "new-fixture");
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 1);
        assert!(!String::from_utf8_lossy(&std::fs::read(&p).unwrap()).contains("new-fixture"));
        std::fs::write(p, b"bad").unwrap();
        assert!(unseal(tmp.path(), &pointer).is_err());
        assert_eq!(
            unseal(tmp.path(), &serde_json::to_string(&saved).unwrap())
                .unwrap()
                .refresh,
            r
        );
        println!("PASS 51KB synthetic refresh, keychain envelope {} bytes, authenticated encrypted file, legacy read, tamper rejection",pointer.len());
    }
    #[test]
    fn profile_roundtrip_and_conflict() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let c = config(&format!("http://{}", server.local_addr().unwrap()))
            .validate()
            .unwrap();
        let a = Account {
            kind: "authenticated".into(),
            subject: "sample-user".into(),
            bearer: Some(std::sync::Arc::new(Zeroizing::new(
                "synthetic".repeat(3000),
            ))),
            ..Default::default()
        };
        let worker = std::thread::spawn(move || {
            for i in 0..4 {
                let (mut s, _) = server.accept().unwrap();
                let mut reader = BufReader::new(&s);
                let mut h = String::new();
                while !h.ends_with("\r\n\r\n") {
                    assert!(reader.read_line(&mut h).unwrap() > 0)
                }
                let h = h.to_lowercase();
                assert!(
                    h.contains("/api/note-profile ")
                        && h.contains("authorization: bearer synthetic")
                );
                if i == 1 || i == 2 {
                    assert!(h.starts_with("post "));
                    let n = h
                        .lines()
                        .find_map(|l| l.strip_prefix("content-length:"))
                        .unwrap()
                        .trim()
                        .parse()
                        .unwrap();
                    let mut body = vec![0; n];
                    reader.read_exact(&mut body).unwrap();
                    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
                    assert_eq!(
                        v,
                        serde_json::json!({"display_name":"新昵称","bio":"简介","revision":"one"})
                    );
                }
                let status = if i == 2 { "409 Conflict" } else { "200 OK" };
                let body=serde_json::json!({"sub":if i==3{"other"}else{"sample-user"},"display_name":if i==0{"原名"}else{"新昵称"},"bio":"简介","revision":if i==0{"one"}else{"two"},"created_at":"2025-01-01T08:00:00+08:00","last_login_at":"2026-12-16T08:56:10+08:00"}).to_string();
                write!(s,"HTTP/1.1 {status}\r\nContent-Length: {}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
            }
        });
        let first = fetch_profile(&c, &a, None).unwrap();
        let change = Some(("新昵称".into(), "简介".into(), "one".into()));
        let next = fetch_profile(&c, &first, change.clone()).unwrap();
        assert_eq!(next.revision, "two");
        assert_eq!(next.display_name.as_deref(), Some("新昵称"));
        assert_eq!(
            fetch_profile(&c, &first, change).err().as_deref(),
            Some("CONFLICT")
        );
        assert_eq!(
            fetch_profile(&c, &first, None).err().as_deref(),
            Some("SESSION")
        );
        assert!(!serde_json::to_string(&next).unwrap().contains("synthetic"));
        worker.join().unwrap();
        println!("PASS GET/POST >24KB header, nickname and bio, revision conflict, wrong subject, private IPC");
    }
    #[test]
    fn public_client_and_provider_routing() {
        for host in [
            "http://example.org",
            "http://127.0.0.1.invalid",
            "https://user@example.org",
            "https://sso.example.org/path",
            "https://example.org/?x=y",
        ] {
            assert!(config(host).validate().is_err());
        }
        let c = config("https://example.org/").validate().unwrap();
        assert_eq!(
            c.authorization("phone", "s", "v", CALLBACK).unwrap_err(),
            "PHONE_UNAVAILABLE"
        );
        for (m, hint) in [("wechat", Some("WeChat")), ("github", Some("GitHub"))] {
            let v = random();
            let state = random();
            let url = c.authorization(m, &state, &v, CALLBACK).unwrap();
            let q: std::collections::HashMap<_, _> = url.query_pairs().collect();
            assert_eq!(q.get("provider_hint").map(|s| s.as_ref()), hint);
            assert_eq!(q["state"], state);
            assert_eq!(q["code_challenge_method"], "S256");
            assert_eq!(
                q["code_challenge"],
                B64.encode(Sha256::digest(v.as_bytes()))
            );
            assert!(!url.as_str().contains(&v));
            assert_eq!(q["redirect_uri"], CALLBACK);
            println!("route {m} hint={hint:?}, S256, callback={CALLBACK}");
        }
    }
    #[test]
    fn reject_stale_or_ambiguous_callback_and_cancel() {
        for url in [
            "/callback?state=wrong&code=demo",
            "/callback?state=test&error=access_denied",
            "/callback?state=test&code=x&code=y",
            "/other?state=test&code=x",
            "/callback?state=test&code=",
            "/callback?state=test&code=%5Bobject%20Object%5D",
            "/callback?state=test&code=undefined",
        ] {
            assert!(parse_callback(url, "test").is_err())
        }
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        assert_eq!(
            callback(listener, "test", || false).unwrap_err(),
            "CANCELLED"
        );
    }
    #[test]
    fn callback_failure_never_displays_success() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut browser = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        browser
            .write_all(
                b"GET /callback?state=test&error=access_denied HTTP/1.1\r\nHost: localhost\r\n\r\n",
            )
            .unwrap();
        assert_eq!(callback(listener, "test", || true).unwrap_err(), "DENIED");
        let mut html = String::new();
        browser.read_to_string(&mut html).unwrap();
        assert!(
            html.contains("登录未完成")
                && !html.contains("已登录")
                && !html.contains("access_denied")
        );
    }
    #[test]
    fn managed_login_settings() {
        let c = configured().unwrap();
        assert_eq!(c.url, "https://sso.cheersai.cloud");
        assert_eq!(c.client_id, "bcf74f09e155e9a19af0");
        for m in ["github", "wechat"] {
            let url = c.authorization(m, "request", "verifier", CALLBACK).unwrap();
            assert!(url
                .query_pairs()
                .any(|(k, v)| k == "prompt" && v == "login"));
        }
    }
    #[test]
    fn simulated_sso_over_real_loopback() {
        use serde_json::json;
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.local_addr().unwrap());
        let c = config(&base).validate().unwrap();
        let responses = vec![
            json!({"issuer":base,"authorization_endpoint":format!("{base}/login/oauth/authorize"),"token_endpoint":format!("{base}/api/login/oauth/access_token"),"userinfo_endpoint":format!("{base}/api/userinfo"),"code_challenge_methods_supported":["S256"]}),
            json!({"access_token":"fixture-only","refresh_token":"test-only","expires_in":60}),
            json!({"name":"13800000000","sub":"user","aud":"note-public","iss":base}),
            json!({"access_token":"second","expires_in":60}),
            json!({"name":"wrong","sub":"user","aud":"other","iss":base}),
        ];
        let service = std::thread::spawn(move || {
            for (i, body) in responses.into_iter().enumerate() {
                let (mut stream, _) = server.accept().unwrap();
                let mut reader = BufReader::new(&stream);
                let mut h = String::new();
                while !h.ends_with("\r\n\r\n") {
                    assert!(reader.read_line(&mut h).unwrap() > 0)
                }
                let h = h.to_lowercase();
                if i == 1 || i == 3 {
                    assert!(h.starts_with("post /api/login/oauth/access_token "));
                    let len = h
                        .lines()
                        .find_map(|l| l.strip_prefix("content-length:"))
                        .unwrap()
                        .trim()
                        .parse()
                        .unwrap();
                    let mut b = vec![0; len];
                    reader.read_exact(&mut b).unwrap();
                    let args: std::collections::HashMap<_, _> =
                        url::form_urlencoded::parse(&b).collect();
                    assert!(!args.contains_key("client_secret"));
                    assert_eq!(args["client_id"], "note-public");
                    if i == 1 {
                        assert_eq!(args["code"], "demo");
                        assert_eq!(args["code_verifier"], "local-test")
                    } else {
                        assert_eq!(args["grant_type"], "refresh_token")
                    }
                }
                if i == 2 {
                    assert!(h.contains("authorization: bearer fixture-only"))
                }
                let payload = body.to_string();
                write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",payload.len(),payload).unwrap();
            }
        });
        discover(&c).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut browser = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        browser
            .write_all(b"GET /callback?state=sample&code=demo HTTP/1.1\r\nHost: localhost\r\n\r\n")
            .unwrap();
        let (code, stream) = callback(listener, "sample", || true).unwrap();
        let t = tokens(
            &c,
            &[
                ("grant_type", "authorization_code"),
                ("code", &code),
                ("code_verifier", "local-test"),
                ("redirect_uri", CALLBACK),
            ],
        )
        .unwrap();
        let (a, _) = identify(&c, &t, "phone").unwrap();
        assert_eq!(a.display_name.as_deref(), Some("1***"));
        let ipc = serde_json::to_string(&a).unwrap();
        assert!(
            !ipc.contains("token") && !ipc.contains("fixture-only") && !ipc.contains("test-only")
        );
        let next = tokens(
            &c,
            &[
                ("grant_type", "refresh_token"),
                ("refresh_token", &t.refresh_token),
            ],
        )
        .unwrap();
        assert!(identify(&c, &next, "phone").is_err());
        receipt(stream, true);
        let mut html = String::new();
        browser.read_to_string(&mut html).unwrap();
        assert!(
            html.contains("已登录") && !html.contains("fixture-only") && !html.contains("demo")
        );
        service.join().unwrap();
        println!("PASS discovery, TCP callback, code exchange, userinfo, redacted IPC, refresh, reject foreign audience");
    }
}

// Unknown/expired state never gets classified as a guest.
pub(crate) fn policy_identity(app: &AppHandle) -> Result<Option<String>, ()> {
    let auth = app.state::<Auth>();
    let guard = auth.serial.try_lock().map_err(|_| ())?;
    let account = guard.as_ref().ok_or(())?;
    if account.kind == "anonymous" {
        return Ok(None);
    }
    if account.kind != "authenticated"
        || account.subject.is_empty()
        || account.expires_at.unwrap_or_default() <= time()
    {
        return Err(());
    }
    Ok(Some(format!(
        "{:x}",
        Sha256::digest(account.subject.as_bytes())
    )))
}
