//! 模型路由（CR-004 EV-8/10/11）：三态分派 rules/local/online。
//!
//! 硬约束：任何在线模型调用必须经 kernel_zero `OutboundGate`（强制 vault 脱敏后出域）；
//! 本模块绝不自行发文本出域。local 为可选安装，不随包捆绑权重。

use crate::{
    config::{AppConfig, ModelMode},
    kernel_zero::{Caller, CryptoVault, OutboundGate, PrivacyError, RedactionProvider},
};
use std::path::Path;
use url::Url;

/// 模型分派决策（纯数据，UI 可明示当前走哪条路）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Route {
    /// 确定性本地规则引擎（现状，零出域）。
    Rules,
    /// 本地模型：需已安装本地权重，推理在进程内。
    Local { model_id: String },
    /// 在线模型：经 OutboundGate 委托 vault 脱敏。
    Online { endpoint: Url, model_id: String },
}

/// 根据配置给出路由；在线模式校验端点合法性（https 或 127.0.0.1）。
pub fn route(cfg: &AppConfig) -> Result<Route, String> {
    match cfg.model.mode {
        ModelMode::Rules => Ok(Route::Rules),
        ModelMode::Local => {
            let id = cfg.model.model_id.clone();
            if id.is_empty() {
                return Err("本地模型未指定 model_id".into());
            }
            if cfg.model.local_install_path.is_none() {
                return Err("本地模型未安装；请在设置页手动下载安装".into());
            }
            Ok(Route::Local { model_id: id })
        }
        ModelMode::Online => {
            let endpoint =
                Url::parse(&cfg.model.endpoint).map_err(|_| "在线模型端点 URL 无效".to_string())?;
            if !(allowed_endpoint(&endpoint)
                || cfg.model.provider == "lan-ollama" && private_ollama(&endpoint))
            {
                return Err("在线端点必须为 https 或 127.0.0.1（内核零约束）".into());
            }
            Ok(Route::Online {
                endpoint,
                model_id: cfg.model.model_id.clone(),
            })
        }
    }
}

/// 把文本按路由送出。Rules 模式原样返回（上层用确定性引擎处理）；
/// Local 模式预留接口（本 MVP 不捆绑权重，返回明确提示）；
/// Online 模式强制走 OutboundGate -> Vault 脱敏 -> HTTPS 出域。
pub fn send<'a>(
    cfg: &AppConfig,
    caller: Caller,
    text: &str,
    provider: Option<&'a RedactionProvider>,
    crypto: &'a CryptoVault,
    directory: &Path,
    api_key: Option<&str>,
) -> Result<String, String> {
    send_tagged(
        cfg,
        caller,
        text,
        provider,
        crypto,
        directory,
        api_key,
        None,
        false,
        uuid::Uuid::new_v4(),
    )
}
#[allow(clippy::too_many_arguments)]
pub fn send_tagged<'a>(
    cfg: &AppConfig,
    caller: Caller,
    text: &str,
    provider: Option<&'a RedactionProvider>,
    crypto: &'a CryptoVault,
    directory: &Path,
    api_key: Option<&str>,
    skill: Option<&str>,
    grounded: bool,
    request: uuid::Uuid,
) -> Result<String, String> {
    if cfg.model.mode == ModelMode::Online && cfg.model.provider == "lan-ollama" {
        let url = Url::parse(&cfg.model.endpoint).map_err(|_| "Invalid LAN endpoint")?;
        if !pinned_ollama(directory, &url) || api_key.is_some() {
            return Err("LAN profile mismatch".into());
        }
    }
    match route(cfg)? {
        Route::Rules => Ok(text.to_string()),
        Route::Local { .. } => Err("本地大模型为可选安装项；当前未启用进程内推理".into()),
        Route::Online { endpoint, model_id } => {
            let gate = OutboundGate {
                provider,
                crypto,
                directory,
            };
            gate.send_tagged(
                caller,
                text,
                &model_id,
                &endpoint,
                api_key,
                skill,
                Some(&cfg.model.provider),
                grounded,
                request,
            )
            .map_err(|e| match e {
                PrivacyError::Vault => {
                    "Vault 脱敏失败，未发送文本。请在「安全管理」检查脱敏服务。".into()
                }
                other => format!("模型调用失败：{other}"),
            })
        }
    }
}

// The local profile is intentionally outside the app bundle and public repository.
pub fn private_ollama(url: &Url) -> bool {
    matches!(url.host(),Some(url::Host::Ipv4(ip)) if ip.is_private())
        && url.scheme() == "http"
        && url.port() == Some(11434)
        && url.path() == "/v1/chat/completions"
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
}
pub fn lan_profile(directory: &Path) -> Option<serde_json::Value> {
    let p = directory.join("ollama-lan.json");
    let meta = p.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > 2048 {
        return None;
    }
    let v: serde_json::Value = serde_json::from_slice(&std::fs::read(p).ok()?).ok()?;
    let url = Url::parse(v["endpoint"].as_str()?).ok()?;
    let model = v["model"].as_str()?;
    if !private_ollama(&url) || model.is_empty() {
        return None;
    }
    Some(serde_json::json!({"endpoint":url.as_str(),"model":model}))
}
pub fn pinned_ollama(directory: &Path, url: &Url) -> bool {
    private_ollama(url) && lan_profile(directory).is_some_and(|p| p["endpoint"] == url.as_str())
}

#[test]
fn lan_is_opt_in_scoped_and_keyless() {
    let dir = tempfile::tempdir().unwrap();
    let url = Url::parse("http://192.168.0.2:11434/v1/chat/completions").unwrap();
    assert!(!allowed_endpoint(&url) && !pinned_ollama(dir.path(), &url));
    std::fs::write(
        dir.path().join("ollama-lan.json"),
        serde_json::json!({"endpoint":url.as_str(),"model":"example"}).to_string(),
    )
    .unwrap();
    assert!(pinned_ollama(dir.path(), &url));
    for invalid in [
        "http://192.168.0.3:11434/v1/chat/completions",
        "http://192.168.0.2:11434/other",
        "http://example.org:11434/v1/chat/completions",
    ] {
        assert!(!pinned_ollama(dir.path(), &Url::parse(invalid).unwrap()));
    }
}

pub fn allowed_endpoint(url: &Url) -> bool {
    (url.scheme() == "https" || (url.scheme() == "http" && url.host_str() == Some("127.0.0.1")))
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
}

#[test]
fn restrict_remote_endpoints() {
    for s in [
        "http://127.0.0.1.example.org",
        "https://user@host",
        "https://host/?key=example",
        "http://example.org",
    ] {
        assert!(!allowed_endpoint(&Url::parse(s).unwrap()));
    }
    assert!(allowed_endpoint(
        &Url::parse("http://127.0.0.1:4001/v1").unwrap()
    ));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::ModelConfig;

    fn cfg(mode: ModelMode, endpoint: &str) -> AppConfig {
        AppConfig {
            model: ModelConfig {
                mode,
                provider: "openai".into(),
                model_id: "m".into(),
                endpoint: endpoint.into(),
                api_key_ref: Some("keychain://llm/openai/primary".into()),
                local_install_path: None,
            },
            ..Default::default()
        }
    }

    #[test]
    fn routes_three_modes() {
        assert_eq!(route(&cfg(ModelMode::Rules, "")).unwrap(), Route::Rules);
        assert!(route(&cfg(ModelMode::Local, "")).is_err()); // 未安装
        assert!(route(&cfg(ModelMode::Online, "https://api.example.com/v1")).is_ok());
        assert!(route(&cfg(ModelMode::Online, "http://example.com")).is_err()); // 非 https/loopback
        assert!(route(&cfg(ModelMode::Online, "http://127.0.0.1:1234/v1")).is_ok());
        // loopback 允许
    }
}
