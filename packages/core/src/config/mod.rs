//! 加密配置库（CR-004 EV-13/14）：5 项用户配置 + 全局/会话双层 scope。
//!
//! 安全基线（调研 Cline/Continue/Cursor 后的设计，见 SDD/07 §10）：
//! - 非敏感配置存 AES-GCM 加密文件（CN01 头，复用 CryptoVault）；
//! - API key **只存引用**（`keychain://...`），值由桌面层在 OS 钥匙串持有；
//! - 原子写（write-then-rename），避免 Cursor 把凭据放可读 SQLite 的坑。

use crate::kernel_zero::CryptoVault;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};

/// 模型来源三态（CR-004）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModelMode {
    /// 默认：确定性本地规则引擎（无出域）。
    Rules,
    /// 可选安装的本地大模型（进程内推理）。
    Local,
    /// 在线大模型服务：必须经 OutboundGate + Vault 脱敏。
    Online,
}

impl Default for ModelMode {
    fn default() -> Self {
        Self::Rules
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelConfig {
    pub mode: ModelMode,
    pub provider: String,
    pub model_id: String,
    /// https 或 127.0.0.1（由 OutboundGate 校验）。
    pub endpoint: String,
    /// keychain:// 引用，绝不明文存 key 值。
    pub api_key_ref: Option<String>,
    pub local_install_path: Option<String>,
}

impl Default for ModelConfig {
    fn default() -> Self {
        Self {
            mode: ModelMode::Rules,
            provider: String::new(),
            model_id: String::new(),
            endpoint: String::new(),
            api_key_ref: None,
            local_install_path: None,
        }
    }
}

/// 用户配置（5 项，CR-004 + CR-005 引用）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AppConfig {
    /// 1. 大模型配置（key 用引用）。
    pub model: ModelConfig,
    /// 2. vault 根目录（笔记 .md 存储位置）。
    #[serde(default)]
    pub vault_path: PathBuf,
    /// 2b. 录音加密文件目录（默认 vault/assets）。
    #[serde(default)]
    pub audio_path: PathBuf,
    /// 3. 是否生成知识图谱（扩展层，默认关）。
    pub enable_graph: bool,
    /// 4. 只针对本会话生成的会议文件（会话级隔离）。
    pub session_scoped_export: bool,
    /// 5. 生效敏感词库的引用（词库本体在 Vault）。
    pub active_sensitive_terms_ref: String,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            model: ModelConfig::default(),
            vault_path: PathBuf::new(),
            audio_path: PathBuf::new(),
            enable_graph: false,
            session_scoped_export: true,
            active_sensitive_terms_ref: "vault://default".into(),
        }
    }
}

/// 设备对"安装本地大模型"的能力判定（EV-9）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelInstallCapability {
    pub can_install: bool,
    pub ram_gb: u32,
    pub free_disk_gb: u32,
    pub supported_chip: bool,
    pub reasons: Vec<String>,
}

impl ModelInstallCapability {
    /// 由桌面层探测到的事实构造；门槛：内存≥16GB、空闲≥6GB、芯片受支持。
    pub fn evaluate(ram_gb: u32, free_disk_gb: u32, supported_chip: bool) -> Self {
        let mut reasons = Vec::new();
        if ram_gb < 16 {
            reasons.push(format!("内存 {ram_gb}GB < 16GB"));
        }
        if free_disk_gb < 6 {
            reasons.push(format!("空闲磁盘 {free_disk_gb}GB < 6GB"));
        }
        if !supported_chip {
            reasons.push("芯片不受支持（需 Apple Silicon 或 AVX2 x86）".into());
        }
        Self {
            can_install: reasons.is_empty(),
            ram_gb,
            free_disk_gb,
            supported_chip,
            reasons,
        }
    }
}

/// 加密配置库：全局 + 会话级。
pub struct ConfigStore {
    root: PathBuf,
    crypto: CryptoVault,
}

impl ConfigStore {
    pub fn new(root: &Path, crypto: CryptoVault) -> Self {
        Self {
            root: root.to_path_buf(),
            crypto,
        }
    }

    fn global_path(&self) -> PathBuf {
        self.root.join("config/settings.cn01")
    }
    fn session_path(&self, id: &str) -> PathBuf {
        self.root.join("sessions").join(id).join("settings.cn01")
    }
    fn ctx(name: &str) -> Vec<u8> {
        format!("config/{name}").into_bytes()
    }

    pub fn load_global(&self) -> Result<AppConfig, String> {
        let path = self.global_path();
        if !path.exists() {
            return Ok(AppConfig::default());
        }
        let raw = self
            .crypto
            .read(&path, &Self::ctx("global"))
            .map_err(|_| "配置已损坏或密钥不匹配".to_string())?;
        serde_json::from_slice(&raw).map_err(|_| "配置数据无效".to_string())
    }

    /// 原子写：先写临时文件再 rename，避免半截配置（Cline 实践）。
    fn write_atomic(&self, path: &Path, ctx: &[u8], cfg: &AppConfig) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|_| "无法创建配置目录".to_string())?;
        }
        let bytes = serde_json::to_vec(cfg).map_err(|_| "配置序列化失败".to_string())?;
        self.crypto
            .save(path, ctx, &bytes)
            .map_err(|_| "配置加密保存失败".to_string())
    }

    pub fn save_global(&self, cfg: &AppConfig) -> Result<(), String> {
        let path = self.global_path();
        let tmp = path.with_extension("cn01.tmp");
        self.write_atomic(&tmp, &Self::ctx("global"), cfg)?;
        fs::rename(&tmp, &path).map_err(|_| "配置落盘失败".to_string())
    }

    /// 会话级覆写：只读 session 文件，不存在时回退全局（双层 scope）。
    pub fn load(&self, session_id: Option<&str>) -> Result<AppConfig, String> {
        let mut cfg = self.load_global()?;
        if let Some(id) = session_id {
            let path = self.session_path(id);
            if path.exists() {
                let raw = self
                    .crypto
                    .read(&path, &Self::ctx(&format!("session/{id}")))
                    .map_err(|_| "会话配置已损坏".to_string())?;
                let over: AppConfig =
                    serde_json::from_slice(&raw).map_err(|_| "会话配置无效".to_string())?;
                // 会话级只覆写会议文件隔离与生效词库引用两项。
                cfg.session_scoped_export = over.session_scoped_export;
                cfg.active_sensitive_terms_ref = over.active_sensitive_terms_ref;
            }
        }
        Ok(cfg)
    }

    pub fn save_session(&self, id: &str, cfg: &AppConfig) -> Result<(), String> {
        let path = self.session_path(id);
        let tmp = path.with_extension("cn01.tmp");
        self.write_atomic(&tmp, &Self::ctx(&format!("session/{id}")), cfg)?;
        fs::rename(&tmp, &path).map_err(|_| "会话配置落盘失败".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cap_evaluate_thresholds() {
        let ok = ModelInstallCapability::evaluate(16, 6, true);
        assert!(ok.can_install && ok.reasons.is_empty());
        let bad = ModelInstallCapability::evaluate(8, 2, false);
        assert!(!bad.can_install);
        assert_eq!(bad.reasons.len(), 3);
    }

    #[test]
    fn config_store_encrypted_and_session_override() {
        let dir = tempfile::tempdir().unwrap();
        let store = ConfigStore::new(
            dir.path(),
            CryptoVault::unlock(CryptoVault::generate_key()),
        );
        let mut global = AppConfig::default();
        global.model.mode = ModelMode::Online;
        global.model.api_key_ref = Some("keychain://llm/openai/primary".into());
        store.save_global(&global).unwrap();
        let loaded = store.load(Some("s1")).unwrap();
        assert_eq!(loaded.model.mode, ModelMode::Online);
        assert_eq!(
            loaded.model.api_key_ref.as_deref(),
            Some("keychain://llm/openai/primary")
        );
        let raw = fs::read(store.global_path()).unwrap();
        assert_eq!(&raw[..4], b"CN01");

        let mut over = AppConfig::default();
        over.session_scoped_export = false;
        over.active_sensitive_terms_ref = "vault://project-x".into();
        store.save_session("s1", &over).unwrap();
        let merged = store.load(Some("s1")).unwrap();
        assert!(!merged.session_scoped_export);
        assert_eq!(merged.active_sensitive_terms_ref, "vault://project-x");
        assert_eq!(merged.model.mode, ModelMode::Online); // 模型来源不被会话覆写
    }
}
