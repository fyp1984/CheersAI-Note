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
            let endpoint = Url::parse(&cfg.model.endpoint)
                .map_err(|_| "在线模型端点 URL 无效".to_string())?;
            if endpoint.scheme() != "https"
                && !(endpoint.scheme() == "http" && endpoint.host_str() == Some("127.0.0.1"))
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
    match route(cfg)? {
        Route::Rules => Ok(text.to_string()),
        Route::Local { .. } => Err("本地大模型为可选安装项；当前未启用进程内推理".into()),
        Route::Online { endpoint, model_id } => {
            let gate = OutboundGate {
                provider,
                crypto,
                directory,
            };
            gate.send(caller, text, &model_id, &endpoint, api_key)
                .map_err(|e| match e {
                    PrivacyError::Vault => "未检测到可用的 cheersai vault，出域已拦截".into(),
                    other => format!("模型调用失败：{other}"),
                })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::ModelConfig;

    fn cfg(mode: ModelMode, endpoint: &str) -> AppConfig {
        let mut c = AppConfig::default();
        c.model = ModelConfig {
            mode,
            provider: "openai".into(),
            model_id: "m".into(),
            endpoint: endpoint.into(),
            api_key_ref: Some("keychain://llm/openai/primary".into()),
            local_install_path: None,
        };
        c
    }

    #[test]
    fn routes_three_modes() {
        assert_eq!(route(&cfg(ModelMode::Rules, "")).unwrap(), Route::Rules);
        assert!(route(&cfg(ModelMode::Local, "")).is_err()); // 未安装
        assert!(route(&cfg(ModelMode::Online, "https://api.example.com/v1")).is_ok());
        assert!(route(&cfg(ModelMode::Online, "http://example.com")).is_err()); // 非 https/loopback
        assert!(route(&cfg(ModelMode::Online, "http://127.0.0.1:1234/v1")).is_ok()); // loopback 允许
    }
}
