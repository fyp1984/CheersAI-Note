//! 微信扫码登录（PRD §03.4 / D-004）：QR + WebSocket 状态 + 服务端换证。
//! AppSecret 只在服务端；客户端只持 token 引用，不落明文。
//! 服务端地址可配置；GitHub/手机号仅预留枚举。

use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LoginMethod {
    Wechat,
    Github, // 预留
    Phone,  // 预留
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LoginStateKind {
    Anonymous,
    QrPending,
    Authenticated,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoginState {
    pub kind: LoginStateKind,
    pub method: Option<LoginMethod>,
    /// 二维码内容（URL 或 ticket），由服务端提供。
    pub qr_content: Option<String>,
    /// 登录态引用（如 keychain://login/wechat），不落明文 token。
    pub session_ref: Option<String>,
}

impl Default for LoginState {
    fn default() -> Self {
        Self {
            kind: LoginStateKind::Anonymous,
            method: None,
            qr_content: None,
            session_ref: None,
        }
    }
}

pub struct LoginStateResource(pub Mutex<LoginState>);

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map_err(|_| "无法访问应用数据目录".into())
}

fn server_url(app: &AppHandle) -> Result<String, String> {
    let path = root(app)?.join("server-url");
    fs::read_to_string(path)
        .map(|s| s.trim().to_string())
        .map_err(|_| "服务端地址未配置".into())
}

#[tauri::command]
pub fn login_server_get(app: AppHandle) -> Option<String> {
    server_url(&app).ok()
}

#[tauri::command]
pub fn login_server_set(app: AppHandle, url: String) -> Result<(), String> {
    if !url.starts_with("https://") && !url.starts_with("http://127.0.0.1") {
        return Err("服务端地址须为 https 或 127.0.0.1".into());
    }
    let dir = root(&app)?;
    fs::create_dir_all(&dir).map_err(|_| "无法创建配置目录".to_string())?;
    let tmp = dir.join("server-url.tmp");
    fs::write(&tmp, &url).map_err(|_| "无法写入配置".to_string())?;
    fs::rename(&tmp, dir.join("server-url")).map_err(|_| "配置落盘失败".to_string())
}

#[tauri::command]
pub fn login_state(rs: tauri::State<'_, LoginStateResource>) -> LoginState {
    rs.0.lock().map(|s| s.clone()).unwrap_or_default()
}

/// 第一步：向配置的服务端请求微信二维码（服务端持有 AppID/Secret）。
#[tauri::command]
pub async fn login_wechat_qr(
    app: AppHandle,
    rs: tauri::State<'_, LoginStateResource>,
) -> Result<String, String> {
    let base = server_url(&app)?;
    let endpoint = format!("{}/api/v1/auth/wechat/qr", base.trim_end_matches('/'));
    let agent = ureq::AgentBuilder::new()
        .timeout(std::time::Duration::from_secs(10))
        .build();
    let reply: serde_json::Value = tauri::async_runtime::spawn_blocking(move || {
        agent
            .get(&endpoint)
            .call()
            .map_err(|e| e.to_string())?
            .into_json::<serde_json::Value>()
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "请求超时".to_string())??;
    let qr = reply
        .get("qr_content")
        .and_then(|v| v.as_str())
        .ok_or("服务端未返回二维码内容")?
        .to_string();
    if let Ok(mut s) = rs.0.lock() {
        s.kind = LoginStateKind::QrPending;
        s.method = Some(LoginMethod::Wechat);
        s.qr_content = Some(qr.clone());
        s.session_ref = None;
    }
    Ok(qr)
}

/// 第二步：轮询服务端状态（扫码中/已确认），确认后只存 session 引用。
#[tauri::command]
pub async fn login_wechat_poll(
    app: AppHandle,
    rs: tauri::State<'_, LoginStateResource>,
) -> Result<LoginState, String> {
    let base = server_url(&app)?;
    let endpoint = format!("{}/api/v1/auth/wechat/poll", base.trim_end_matches('/'));
    let agent = ureq::AgentBuilder::new()
        .timeout(std::time::Duration::from_secs(10))
        .build();
    let reply: serde_json::Value = tauri::async_runtime::spawn_blocking(move || {
        agent
            .get(&endpoint)
            .call()
            .map_err(|e| e.to_string())?
            .into_json::<serde_json::Value>()
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "请求超时".to_string())??;
    let status = reply
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("pending");
    if status == "confirmed" {
        if let Ok(mut s) = rs.0.lock() {
            s.kind = LoginStateKind::Authenticated;
            s.session_ref = Some("keychain://login/wechat".into());
            s.qr_content = None;
        }
    }
    Ok(rs.0.lock().map(|s| s.clone()).unwrap_or_default())
}

#[tauri::command]
pub fn login_logout(rs: tauri::State<'_, LoginStateResource>) -> LoginState {
    if let Ok(mut s) = rs.0.lock() {
        *s = LoginState::default();
    }
    LoginState::default()
}
