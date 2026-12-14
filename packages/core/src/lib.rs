//! # CheersAI Note 业务内核（`cheersai-note-core`）
//!
//! 纯 Rust、**零平台依赖**的业务逻辑层。桌面端直连本 crate，移动端后续通过
//! 薄 JNI / Swift Bridge 复用同一份逻辑（见 `02_方案/02. 三端适配方案.md` §02）。
//!
//! ## 分层（见 `02_方案/01. 技术架构设计.md`）
//!
//! - [`kernel_zero`]：隐私与出域管控（**贯穿层**，所有大模型调用必经）。
//! - [`capability`]：平台能力探测，产出 [`capability::CapabilityProfile`]。
//! - [`types`]：跨内核共享的基础类型（音源、对齐级别、时间锚点）。
//! - [`audio_pipeline`] / [`asr`] / [`alignment`]：语音流水线（M1.2 / M1.4）。
//! - [`live_doc`]：活文档数据模型（时间轴，唯一数据实体）。
//! - [`summary`] / [`question`] / [`knowledge`] / [`skill`]：内核二 / 三 / 知识层 / 内容预置。
//!
//! ## 不变量
//!
//! **内核零是唯一出域口**：任何要调用大模型的模块都必须经
//! [`kernel_zero`]，无法绕过。本 crate 不提供任何绕过 [`kernel_zero`] 的出域 API。

pub mod alignment;
pub mod asr;
pub mod audio_pipeline;
pub mod capability;
pub mod components;
pub mod config;
pub mod content;
pub mod kernel_zero;
pub mod knowledge;
pub mod live_doc;
pub mod model;
pub mod question;
pub mod sensitivity;
pub mod session;
pub mod skill;
pub mod summary;
pub mod types;

/// 语义化版本（取自 Cargo.toml）。
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// 主 Slogan（README 与 UI 共用，避免各处手写漂移）。
pub const SLOGAN: &str = "不止安心地记录，更能智慧地提问。";
/// 品牌副标（PRD v0.4.0 / CR-006）。
pub const SLOGAN_SUB: &str = "CheersAI Note · 对话现场的提问副驾 —— 记得下，问得深。";
