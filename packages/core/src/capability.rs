//! 平台能力探测（M1.1）
//!
//! 单一真相源：`02_方案/02. 三端适配方案.md` §01 能力矩阵与 §04.1 能力分级，
//! 以及 `02_方案/01. 技术架构设计.md` §02.1 的 `CapabilityProfile`。
//!
//! 原则：**宁可明确告诉用户「这个做不了」，也不做假支持。** 移动端的降级必须在 UI 明示。
//!
//! 桌面端与移动端共享同一份行为契约：`tests/fixtures/capability-contracts.json`
//! （见 `packages/core/tests/capability_contract.rs`），防止平台实现漂移。

use serde::{Deserialize, Serialize};

/// 运行平台。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Platform {
    Macos,
    Windows,
    Linux,
    Android,
    Ios,
    Unknown,
}

impl Platform {
    /// 依据编译目标推断当前平台。移动端在 M2/M3 通过各平台外壳显式覆盖。
    pub const fn current() -> Self {
        #[cfg(target_os = "macos")]
        {
            Platform::Macos
        }
        #[cfg(target_os = "windows")]
        {
            Platform::Windows
        }
        #[cfg(target_os = "linux")]
        {
            Platform::Linux
        }
        #[cfg(target_os = "android")]
        {
            Platform::Android
        }
        #[cfg(target_os = "ios")]
        {
            Platform::Ios
        }
        #[cfg(not(any(
            target_os = "macos",
            target_os = "windows",
            target_os = "linux",
            target_os = "android",
            target_os = "ios"
        )))]
        {
            Platform::Unknown
        }
    }
}

/// 某项能力在平台上的可用程度。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Availability {
    /// 官方 API 完整支持。
    Full,
    /// 部分机型 / 需运行时探测（如 Android MediaProjection）。
    Partial,
    /// 系统层面不可用（如 iOS 采集其他 App 音频）。
    None,
}

/// 后台持续采集能力。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BackgroundCapture {
    /// 可长期后台采集（桌面 / Android 前台 Service）。
    Allowed,
    /// 受限，进入后台可能中断（iOS），必须在会话开始时提示保持前台。
    Restricted,
    /// 不支持。
    None,
}

/// 能力等级（见三端适配方案 §04.1）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CapabilityLevel {
    /// L0 完整：可双音源、说话人确定区分。
    L0Full,
    /// L1 线下：仅麦克风，对方声音经扬声器被拾取，说话人为 diarization 推测值。
    L1Offline,
    /// L2 不支持：无可用音源（如通话/VoIP）。
    L2Unsupported,
}

impl CapabilityLevel {
    /// UI 必须原样显示的明示文案（见 §04.1）。
    pub const fn message(self) -> &'static str {
        match self {
            CapabilityLevel::L0Full => "正在采集双方声音",
            CapabilityLevel::L1Offline => "当前只能采集现场声音；线上会议请使用电脑端",
            CapabilityLevel::L2Unsupported => "系统限制，无法录制通话",
        }
    }
}

/// 平台能力档案。构造后为纯数据，可由 UI / 移动端外壳直接消费。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct CapabilityProfile {
    pub platform: Platform,
    /// 麦克风采集（唯一在全部平台可用的音源，且必须用户显式启用）。
    pub microphone: bool,
    /// 系统音采集能力（对方声音来源）。
    pub system_audio: Availability,
    /// 通话 / VoIP 录音（全部平台为 false，见能力矩阵）。
    pub can_record_call: bool,
    /// 后台持续采集（iOS 受限）。
    pub background_capture: BackgroundCapture,
    /// 悬浮窗对屏幕共享不可见（桌面端才有）。
    pub screen_share_invisible: bool,
    /// 词级对齐（WhisperX）。移动端降级为段级。
    pub word_level_alignment: bool,
    /// 本地 RAG（sqlite-vec + BGE-small-zh），全平台可用。
    pub local_rag: bool,
    /// 生物解锁 Keychain（桌面 Touch ID / Windows Hello / 移动端指纹或面容）。
    pub biometric_unlock: bool,
}

impl CapabilityProfile {
    /// 是否具备「双音源独立队列」的物理基础。
    pub const fn is_dual_source(&self) -> bool {
        matches!(
            self.system_audio,
            Availability::Full | Availability::Partial
        )
    }

    /// 推导能力等级 L0/L1/L2。
    pub const fn level(&self) -> CapabilityLevel {
        if matches!(self.system_audio, Availability::Full) {
            CapabilityLevel::L0Full
        } else if self.microphone {
            CapabilityLevel::L1Offline
        } else {
            CapabilityLevel::L2Unsupported
        }
    }

    /// 应展示给用户的能力说明文案。
    pub const fn status_message(&self) -> &'static str {
        self.level().message()
    }
}

/// 依据平台返回默认能力档案（三端适配方案 §01 能力矩阵的编码）。
///
/// `system_audio == Partial`（Android）是否最终落在 L0，取决于会话启动时的
/// MediaProjection 运行时探测结果——M2 会在此基础上细化。
pub const fn defaults_for(platform: Platform) -> CapabilityProfile {
    match platform {
        // 桌面端：唯一能完整交付三大内核的形态。
        Platform::Macos | Platform::Windows => CapabilityProfile {
            platform,
            microphone: true,
            system_audio: Availability::Full,
            can_record_call: false,
            background_capture: BackgroundCapture::Allowed,
            screen_share_invisible: true,
            word_level_alignment: true,
            local_rag: true,
            biometric_unlock: true,
        },
        // Linux 非 MVP，保守声明能力。
        Platform::Linux => CapabilityProfile {
            platform,
            microphone: true,
            system_audio: Availability::Partial,
            can_record_call: false,
            background_capture: BackgroundCapture::Allowed,
            screen_share_invisible: false,
            word_level_alignment: true,
            local_rag: true,
            biometric_unlock: false,
        },
        // Android：MediaProjection 部分机型可用，词级对齐降级。
        Platform::Android => CapabilityProfile {
            platform,
            microphone: true,
            system_audio: Availability::Partial,
            can_record_call: false,
            background_capture: BackgroundCapture::Allowed,
            screen_share_invisible: false,
            word_level_alignment: false,
            local_rag: true,
            biometric_unlock: true,
        },
        // iOS：系统音不可采集，后台受限，词级对齐降级。
        Platform::Ios => CapabilityProfile {
            platform,
            microphone: true,
            system_audio: Availability::None,
            can_record_call: false,
            background_capture: BackgroundCapture::Restricted,
            screen_share_invisible: false,
            word_level_alignment: false,
            local_rag: true,
            biometric_unlock: true,
        },
        Platform::Unknown => CapabilityProfile {
            platform,
            microphone: true,
            system_audio: Availability::None,
            can_record_call: false,
            background_capture: BackgroundCapture::Restricted,
            screen_share_invisible: false,
            word_level_alignment: false,
            local_rag: true,
            biometric_unlock: false,
        },
    }
}

/// 探测当前进程运行平台的能力档案。
pub const fn detect() -> CapabilityProfile {
    defaults_for(Platform::current())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_is_l0_full_and_dual_source() {
        let p = defaults_for(Platform::Macos);
        assert_eq!(p.level(), CapabilityLevel::L0Full);
        assert!(p.is_dual_source());
        assert!(p.word_level_alignment);
        assert!(!p.can_record_call);
    }

    #[test]
    fn ios_is_l1_offline_single_source() {
        let p = defaults_for(Platform::Ios);
        assert_eq!(p.level(), CapabilityLevel::L1Offline);
        assert!(!p.is_dual_source());
        assert!(!p.word_level_alignment);
        assert_eq!(p.background_capture, BackgroundCapture::Restricted);
    }

    #[test]
    fn call_recording_never_supported() {
        for plat in [
            Platform::Macos,
            Platform::Windows,
            Platform::Linux,
            Platform::Android,
            Platform::Ios,
            Platform::Unknown,
        ] {
            assert!(!defaults_for(plat).can_record_call, "{plat:?}");
        }
    }

    #[test]
    fn level_message_matches_spec() {
        assert_eq!(CapabilityLevel::L0Full.message(), "正在采集双方声音");
        assert!(CapabilityLevel::L1Offline.message().contains("电脑端"));
        assert!(CapabilityLevel::L2Unsupported
            .message()
            .contains("无法录制通话"));
    }
}
