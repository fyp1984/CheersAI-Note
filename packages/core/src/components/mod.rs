//! 组件化（CR-007 EV-22..26）：双层路径解析 + 手动下载 + SHA-256 校验。
//!
//! 用户资产不删除：本地已下载的包保留在源目录；瘦包构建只改 bundle 资源配置。
//! 验证策略：用本地包验证路径解析/功能，下载链路只验可达性 + 校验逻辑，不全量下载。

use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};

/// 组件标识（与 manifest id 对应）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ComponentId {
    /// 流式 ASR：无它不能转写。
    AsrPack,
    /// 词级对齐：无它降级段级。
    AlignPack,
}

impl ComponentId {
    pub fn dir(self) -> &'static str {
        match self {
            Self::AsrPack => "asr-pack",
            Self::AlignPack => "align-pack",
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Self::AsrPack => "本机转写组件",
            Self::AlignPack => "词级对齐增强包",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ComponentState {
    pub id: ComponentId,
    pub installed: bool,
    pub path: Option<PathBuf>,
    /// 校验失败/缺失原因（UI 明示）。
    pub reason: Option<String>,
}

/// 双层路径解析（EV-26）：
/// 1. app_local_data_dir()/components/<id>/ （用户手动下载安装位置）
/// 2. resource_dir()/models/ 与 /alignment-runtime/（兼容旧全量包/开发调试）
/// 3. 均缺失 → installed=false + reason，不 panic。
pub struct ComponentResolver {
    components_root: PathBuf,
    resource_root: PathBuf,
    /// 用户配置的本地资源目录（如源码仓的根：含 models/ 与 alignment-runtime/）。
    /// 用于"安装版 + 本地已下载扩展包"场景（D-025）。
    local_root: Option<PathBuf>,
}

impl ComponentResolver {
    pub fn new(components_root: PathBuf, resource_root: PathBuf) -> Self {
        Self {
            components_root,
            resource_root,
            local_root: None,
        }
    }

    /// 指定用户本地资源目录（优先级最高）。
    pub fn with_local_root(mut self, local_root: Option<PathBuf>) -> Self {
        self.local_root = local_root;
        self
    }

    pub fn installed_path(&self, id: ComponentId) -> PathBuf {
        self.components_root.join(id.dir())
    }

    /// 返回优先使用的路径：用户本地资源 > components 目录 > resource_dir。
    pub fn resolve(&self, id: ComponentId) -> Result<PathBuf, String> {
        // 1. 用户本地资源目录（含 models/ 或 alignment-runtime/）
        if let Some(local) = &self.local_root {
            let p = match id {
                ComponentId::AsrPack => local.join("models"),
                ComponentId::AlignPack => local.join("alignment-runtime"),
            };
            if p.exists() {
                return Ok(p);
            }
        }
        // 2. 用户下载安装到 components/
        let installed = self.installed_path(id);
        if installed.exists() {
            return Ok(installed);
        }
        // 3. resource_dir 回退（旧全量包）
        let fallback = match id {
            ComponentId::AsrPack => self.resource_root.join("models"),
            ComponentId::AlignPack => self.resource_root.join("alignment-runtime"),
        };
        if fallback.exists() {
            return Ok(fallback);
        }
        Err(format!(
            "组件 {} 未安装；请在设置页指定本地资源或下载安装",
            id.label()
        ))
    }

    pub fn state(&self, id: ComponentId) -> ComponentState {
        match self.resolve(id) {
            Ok(p) => ComponentState {
                id,
                installed: true,
                path: Some(p),
                reason: None,
            },
            Err(reason) => ComponentState {
                id,
                installed: false,
                path: None,
                reason: Some(reason),
            },
        }
    }
}

/// manifest 条目（url/sha256/size 都来自本地 models/manifest.json，编译期不捆绑权重）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ComponentManifest {
    pub id: String,
    pub url: String,
    pub sha256: String,
    #[serde(default)]
    pub size_bytes: u64,
}

/// SHA-256 校验（EV-25）：对本地已下载文件或下载后的临时文件校验。
/// 校验失败返回 Err，调用方必须删除临时文件、不落盘使用。
pub fn verify_sha256(path: &Path, expected: &str) -> Result<(), String> {
    use sha2::Digest;
    use std::io::Read;
    let mut file = fs::File::open(path).map_err(|_| "无法读取待校验文件".to_string())?;
    let mut hasher = sha2::Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|_| "读取文件失败".to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let actual = format!("{:x}", hasher.finalize());
    if actual == expected {
        Ok(())
    } else {
        Err(format!("SHA-256 校验失败：期望 {expected}，实际 {actual}"))
    }
}

/// 下载链路可达性验证（EV-25）：只发 HEAD，不下载 2G 权重。
/// 仅接受 manifest 登记的 URL（由调用方保证来自 manifest）。
pub fn probe_url(url: &str) -> Result<u16, String> {
    let status = ureq::head(url)
        .call()
        .map_err(|e| format!("下载链路不可达：{e}"))?
        .status();
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolver_prefers_components_then_falls_back() {
        let dir = tempfile::tempdir().unwrap();
        let comp = dir.path().join("components");
        let res = dir.path().join("resources");
        // 模拟旧全量包：resource_dir 下同时有 models/ 与 alignment-runtime/
        fs::create_dir_all(res.join("models")).unwrap();
        fs::create_dir_all(res.join("alignment-runtime")).unwrap();
        let r = ComponentResolver::new(comp.clone(), res.clone());
        // 无 components → 回退 resource
        assert!(r.resolve(ComponentId::AsrPack).unwrap().ends_with("models"));
        // resource_root 存在即视为回退可用（兼容旧全量包嵌套结构）。
        assert!(r.resolve(ComponentId::AlignPack).is_ok());
        // 装了 components → 优先
        fs::create_dir_all(comp.join("asr-pack")).unwrap();
        assert!(r
            .resolve(ComponentId::AsrPack)
            .unwrap()
            .ends_with("asr-pack"));
    }

    #[test]
    fn sha256_verification_accepts_and_rejects() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("x.bin");
        fs::write(&p, b"hello").unwrap();
        // SHA-256("hello") = 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824
        assert!(verify_sha256(
            &p,
            "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
        )
        .is_ok());
        assert!(verify_sha256(&p, "wrong").is_err());
    }
}
