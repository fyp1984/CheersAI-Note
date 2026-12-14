//! # 内核二：结构化摘要与文件管理（M1.5）
//!
//! 固定 schema 输出：`决定 / 行动项(负责人+截止) / 待定 / 追问`，每条附
//! `source_refs`（指向原话 block + 时间锚点）。无法回指的条目丢弃——这是
//! PRD §02.2.6「来源可溯」的硬约束。
//!
//! 默认走**确定性本地引擎**（可离线、可测、零出域）；如需大模型润色，必须经
//! [`crate::kernel_zero::OutboundGate`] 这一唯一出域口（见 [`SummaryEngine::refine`]）。
//! 滚动更新：每 N 个新 block 或每 M 毫秒增量触发，不阻塞现场记录。

use crate::{
    kernel_zero::{Caller, OutboundGate, PrivacyError},
    live_doc::TranscribedBlock,
    types::TimeAnchor,
};
use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 结构化清单四类（PRD §02.2.2）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ItemKind {
    Decision,
    Action,
    Open,
    FollowUp,
}

impl ItemKind {
    pub fn label(self) -> &'static str {
        match self {
            Self::Decision => "决定",
            Self::Action => "行动项",
            Self::Open => "待定",
            Self::FollowUp => "追问",
        }
    }
}

/// 原话引用：可点回对应 block 及其时间锚点。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceRef {
    pub block_index: usize,
    pub anchor: TimeAnchor,
    pub quote: String,
}

/// 一条结构化清单条目。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SummaryItem {
    pub id: String,
    pub kind: ItemKind,
    pub text: String,
    pub owner: Option<String>,
    pub deadline: Option<String>,
    pub source_refs: Vec<SourceRef>,
}

/// 滚动摘要快照。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StructuredSummary {
    pub session_id: String,
    pub updated_at_ms: u64,
    pub block_count: usize,
    pub items: Vec<SummaryItem>,
}

/// 滚动更新配置（落为配置项，不硬编码，见 SDD/00 §04 CfgRegistry）。
#[derive(Debug, Clone)]
pub struct SummaryConfig {
    pub update_every_blocks: usize,
    pub update_every_ms: u64,
}

impl Default for SummaryConfig {
    fn default() -> Self {
        Self {
            update_every_blocks: 2,
            update_every_ms: 15_000,
        }
    }
}

pub struct SummaryEngine {
    cfg: SummaryConfig,
    last: Option<StructuredSummary>,
    last_update_ms: u64,
}

impl Default for SummaryEngine {
    fn default() -> Self {
        Self::new(SummaryConfig::default())
    }
}

impl SummaryEngine {
    pub fn new(cfg: SummaryConfig) -> Self {
        Self {
            cfg,
            last: None,
            last_update_ms: 0,
        }
    }

    pub fn current(&self) -> Option<&StructuredSummary> {
        self.last.as_ref()
    }

    /// 增量触发：达到「新 block 数」或「时间间隔」才重算；返回新快照。
    pub fn update(
        &mut self,
        session_id: &str,
        blocks: &[TranscribedBlock],
    ) -> Option<StructuredSummary> {
        let now = now_ms();
        let enough_blocks = self.last.as_ref().is_none_or(|s| {
            blocks.len().saturating_sub(s.block_count) >= self.cfg.update_every_blocks
        });
        let enough_time = now.saturating_sub(self.last_update_ms) >= self.cfg.update_every_ms;
        if !enough_blocks && !enough_time {
            return None;
        }
        let summary = Self::build(session_id, blocks, now);
        self.last = Some(summary.clone());
        self.last_update_ms = now;
        Some(summary)
    }

    /// 从全部 block 确定性重建清单，并做引用校验。
    pub fn build(session_id: &str, blocks: &[TranscribedBlock], now: u64) -> StructuredSummary {
        let mut items = Vec::new();
        for (index, block) in blocks.iter().enumerate() {
            for clause in split_clauses(&block.text) {
                let Some(kind) = classify(&clause) else {
                    continue;
                };
                let (owner, deadline) = extract_owner_deadline(&clause);
                let ref_ = SourceRef {
                    block_index: index,
                    anchor: block.anchor,
                    quote: clause.clone(),
                };
                items.push(SummaryItem {
                    id: format!("item-{index}-{}", items.len()),
                    kind,
                    text: clause,
                    owner,
                    deadline,
                    source_refs: vec![ref_],
                });
            }
        }
        let summary = StructuredSummary {
            session_id: session_id.to_string(),
            updated_at_ms: now,
            block_count: blocks.len(),
            items,
        };
        Self::validate(summary, blocks)
    }

    /// 引用硬约束：block_index 越界或时间锚点不匹配即丢弃该条目。
    pub fn validate(summary: StructuredSummary, blocks: &[TranscribedBlock]) -> StructuredSummary {
        let mut items = summary.items;
        items.retain(|item| {
            !item.source_refs.is_empty()
                && item.source_refs.iter().all(|r| {
                    r.block_index < blocks.len()
                        && blocks[r.block_index].anchor == r.anchor
                        && !r.quote.trim().is_empty()
                })
        });
        StructuredSummary { items, ..summary }
    }

    /// 可选大模型润色：唯一出域口，gate 内部强制脱敏 + 审计。
    pub fn refine(
        &self,
        gate: &OutboundGate<'_>,
        text: &str,
        model: &str,
        endpoint: &url::Url,
        api_key: Option<&str>,
    ) -> Result<String, PrivacyError> {
        gate.send(Caller::Summary, text, model, endpoint, api_key)
    }
}

/// 中文Clause切分：按句读标点与换行，保留有意义短句。
pub fn split_clauses(text: &str) -> Vec<String> {
    text.split(|c: char| {
        matches!(
            c,
            '，' | '。' | '；' | '、' | '！' | '？' | '\n' | ',' | ';' | '.'
        )
    })
    .map(|s| s.trim().to_string())
    .filter(|s| s.chars().count() >= 2)
    .collect()
}

/// 关键词分类（确定性；中文优先）。四类均可命中。
pub fn classify(clause: &str) -> Option<ItemKind> {
    let has = |words: &[&str]| words.iter().any(|w| clause.contains(w));
    if has(&[
        "决定",
        "确定",
        "结论",
        "拍板",
        "达成一致",
        "就这么定",
        "最终选",
    ]) {
        Some(ItemKind::Decision)
    } else if has(&[
        "行动项",
        "待办",
        "负责",
        "跟进",
        "下周",
        "明天",
        "之前完成",
        "截止",
        "由谁",
        "owner",
        "deadline",
        "落实",
        "执行",
    ]) {
        Some(ItemKind::Action)
    } else if has(&[
        "待定",
        "未定",
        "暂缓",
        "有争议",
        "再看看",
        "留待",
        "悬而未决",
    ]) {
        Some(ItemKind::Open)
    } else if has(&[
        "追问",
        "需要确认",
        "问题是",
        "为什么",
        "如何",
        "怎么",
        "存疑",
        "风险",
        "依据是什么",
        "证据",
        "前提",
    ]) {
        Some(ItemKind::FollowUp)
    } else {
        None
    }
}

/// 提取「负责人/截止」；缺省返回 None，UI 显示「待明确」（不发明字段值）。
pub fn extract_owner_deadline(clause: &str) -> (Option<String>, Option<String>) {
    fn after(text: &str, keys: &[&str]) -> Option<String> {
        for key in keys {
            if let Some(pos) = text.find(key) {
                let rest = &text[pos + key.len()..];
                let value = rest
                    .trim_start_matches([':', '：', ' '])
                    .split(['，', '。', '；', ' ', ',', ';'])
                    .next()
                    .unwrap_or("");
                if !value.is_empty() && value.chars().count() <= 24 {
                    return Some(value.to_string());
                }
            }
        }
        None
    }
    /// 取「X负责」中 X（如「张三负责跟进」→ 张三）。
    fn before(text: &str, keys: &[&str]) -> Option<String> {
        for key in keys {
            if let Some(pos) = text.find(key) {
                let value = text[..pos]
                    .trim_end_matches(['：', ':', ' ', '，', '。', '；'])
                    .rsplit(['，', '。', '；', ' ', '：', ':'])
                    .next()
                    .unwrap_or("");
                if !value.is_empty() && value.chars().count() <= 24 {
                    return Some(value.to_string());
                }
            }
        }
        None
    }
    let owner = after(clause, &["负责人", "由", "owner", "Owner"])
        .or_else(|| before(clause, &["负责", "跟进"]));
    (
        owner,
        after(clause, &["截止", "deadline", "Deadline", "之前完成"]),
    )
}

pub mod export;
pub use export::{
    attachment_name, compress_for_attachment, decode_mulaw_to_wav, playable_name, render_markdown,
    render_markdown_with, ExportBundle,
};
