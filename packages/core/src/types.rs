//! 跨内核共享的基础类型（零平台依赖）。

use serde::{Deserialize, Serialize};

/// 音源标签。双音源下为**确定值**；单音源（移动端 L1）下为 diarization 推测值。
///
/// - `Me` = 我方麦克风（必须用户显式启用）。
/// - `Them` = 对方系统音（平台支持时）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceLabel {
    /// 我方（麦克风）。
    Me,
    /// 对方（系统音）。
    Them,
}

/// 时间对齐精度等级。
///
/// 桌面端跑 WhisperX 词级对齐（`Word`）；移动端降级为 sherpa-onnx 段级时间戳（`Segment`）。
/// 上层引用逻辑对两级保持一致，差异只体现在 UI 精度提示与 `confidence`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AlignmentLevel {
    /// 词级对齐（±50ms 目标）。
    Word,
    /// 段级时间戳（移动端降级）。
    Segment,
}

/// 时间锚点：以会话开始的单调时钟为基准的毫秒偏移。
///
/// 音频与文本共用同一时间轴（见三端适配方案 §06「时钟同步」）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct TimeAnchor {
    /// 相对会话开始的起始毫秒。
    pub start_ms: u64,
    /// 结束毫秒（含）。
    pub end_ms: u64,
}

impl TimeAnchor {
    pub const fn new(start_ms: u64, end_ms: u64) -> Self {
        Self { start_ms, end_ms }
    }

    pub const fn duration_ms(&self) -> u64 {
        self.end_ms.saturating_sub(self.start_ms)
    }
}

/// 说话人归属的可信度来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpeakerConfidence {
    /// 来自双音源物理分离（确定）。
    Physical,
    /// 来自 diarization 推测（单音源场景，低置信，允许人工纠正）。
    Diarized,
}
