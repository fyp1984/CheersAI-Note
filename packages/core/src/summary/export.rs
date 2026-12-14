//! Markdown 导出（PRD §02.2.3/§02.2.4/§02.2.6）。
//!
//! 正文为纯文本 Markdown；每条决定/行动项附 `[回听](./assets/<加密附件>)` 相对
//! 链接，指向本机加密保存的录音附件。无本工具的编辑器/Obsidian 可正常打开。

use super::{ItemKind, StructuredSummary};

/// mm:ss 时间标签（相对会话开始）。
pub fn mmss(ms: u64) -> String {
    let total = ms / 1000;
    format!("{:02}:{:02}", total / 60, total % 60)
}

/// 加密录音附件文件名（相对 Markdown 所在 assets/ 目录）。
pub fn attachment_name(session_id: &str) -> String {
    let safe: String = session_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    format!("{safe}-audio.cn01")
}

/// 录音压缩（PRD §02.2.5）：16 kHz i16 → 8 kHz μ-law，约 28.8 MB/小时，
/// 落在 20–30 MB 目标区间内。纯 Rust、零外部工具依赖，离线可用。
pub fn compress_for_attachment(raw_pcm_le: &[u8]) -> Vec<u8> {
    raw_pcm_le
        .as_chunks::<2>()
        .0
        .iter()
        .copied()
        .map(i16::from_le_bytes)
        .step_by(2)
        .map(linear2ulaw)
        .collect()
}

/// G.711 μ-law 单样本编码（标准位操作实现）。
fn linear2ulaw(sample: i16) -> u8 {
    let mut pcm = (sample >> 2) as i32;
    let sign = if pcm < 0 { 0x80u8 } else { 0u8 };
    if pcm < 0 {
        pcm = -pcm;
    }
    pcm += 0x84;
    let mut seg = 0u8;
    while pcm > 0x8ff {
        pcm >>= 1;
        seg += 1;
    }
    let mantissa = ((pcm >> 4) & 0x0f) as u8;
    !(sign | (seg << 4) | mantissa)
}

/// 把 8kHz μ-law 附件解码为标准 16-bit PCM WAV（44 字节头），
/// 使 Obsidian / 纯文本编辑器可点击播放；原始加密件另存。
pub fn decode_mulaw_to_wav(mulaw: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(44 + mulaw.len() * 2);
    let data_len = (mulaw.len() * 2) as u32;
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36u32 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&8000u32.to_le_bytes()); // 8 kHz
    out.extend_from_slice(&16000u32.to_le_bytes()); // byte rate
    out.extend_from_slice(&2u16.to_le_bytes()); // block align
    out.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for &b in mulaw {
        out.extend_from_slice(&ulaw2linear(b).to_le_bytes());
    }
    out
}

/// G.711 μ-law 解码。
fn ulaw2linear(byte: u8) -> i16 {
    let value = !byte;
    let sign = value & 0x80;
    let exponent = ((value >> 4) & 0x07) as i32;
    let mantissa = (value & 0x0F) as i32;
    let mut sample = ((mantissa << 3) + 0x84) << exponent;
    sample -= 0x84;
    if sign != 0 {
        -sample as i16
    } else {
        sample as i16
    }
}

/// 可播放附件文件名（与加密原件对应）。
pub fn playable_name(session_id: &str) -> String {
    let safe: String = session_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    format!("{safe}-audio.wav")
}

/// 导出产物描述：Markdown 正文 + 附件相对路径 + 引用计数。
#[derive(Debug, Clone)]
pub struct ExportBundle {
    pub markdown: String,
    /// 加密原件文件名（隐私基线）。
    pub attachment_name: String,
    /// Markdown 链接指向的可播放副本相对路径。
    pub attachment_rel: String,
    /// 可播放副本文件名。
    pub playable_name: String,
    pub referenced_items: usize,
}

/// 渲染清单体 Markdown（默认使用预置 Skill 内容配置）。
pub fn render_markdown(summary: &StructuredSummary) -> ExportBundle {
    let content = crate::content::ContentConfig::builtin()
        .expect("预置 Skill 校验失败，拒绝以非合规格式导出");
    render_markdown_with(summary, &content)
}

/// 按 Skill 内容配置渲染：分区标题、清单体格式均可配置；来源仍是现场 block。
pub fn render_markdown_with(
    summary: &StructuredSummary,
    content: &crate::content::ContentConfig,
) -> ExportBundle {
    let attachment = attachment_name(&summary.session_id);
    let playable = playable_name(&summary.session_id);
    // EV-7：链接指向可播放 WAV；加密原件在同目录保留，文首明示。
    let rel = format!("./assets/{playable}");
    let mut out = String::new();
    out.push_str(&format!("# 会话纪要 · {}\n\n", summary.session_id));
    out.push_str(&format!("> 生成时间锚点：{} ms\n", summary.updated_at_ms));
    out.push_str(&format!(
        "> 隐私：文本经 cheersai vault 脱敏后才出域；音频仅本机处理并加密保存（原件 `{attachment}`），下方链接为本地可播放副本。\n\n"
    ));

    let kinds = [
        ItemKind::Decision,
        ItemKind::Action,
        ItemKind::Open,
        ItemKind::FollowUp,
    ];
    let mut referenced = 0usize;
    for (idx, kind) in kinds.into_iter().enumerate() {
        let items: Vec<_> = summary.items.iter().filter(|i| i.kind == kind).collect();
        if items.is_empty() {
            continue;
        }
        out.push_str(&format!("## {}\n\n", content.summary_sections[idx]));
        for item in items {
            referenced += 1;
            let anchor = item
                .source_refs
                .first()
                .map(|r| r.anchor.start_ms)
                .unwrap_or(0);
            let stamp = mmss(anchor);
            let head = if kind == ItemKind::Action && content.checklist {
                "- [ ] "
            } else {
                "- "
            };
            out.push_str(head);
            out.push_str(&item.text);
            if let Some(owner) = &item.owner {
                out.push_str(&format!(" · 负责人：{owner}"));
            }
            if let Some(deadline) = &item.deadline {
                out.push_str(&format!(" · 截止：{deadline}"));
            }
            if kind == ItemKind::Action && (item.owner.is_none() || item.deadline.is_none()) {
                out.push_str(" · 负责人/截止：待明确");
            }
            out.push_str(&format!(" · `{stamp}` [回听原话]({rel})\n"));
        }
        out.push('\n');
    }
    if summary.items.is_empty() {
        out.push_str("本次会话暂无可回指的决定 / 行动项 / 待定 / 追问。\n\n");
    }
    out.push_str("---\n");
    out.push_str(&format!(
        "共 {} 个 block，{} 条可回指条目。\n",
        summary.block_count, referenced
    ));

    ExportBundle {
        markdown: out,
        attachment_name: attachment,
        attachment_rel: rel,
        playable_name: playable,
        referenced_items: referenced,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        summary::{ItemKind, SourceRef, SummaryItem},
        types::TimeAnchor,
    };

    fn sample() -> StructuredSummary {
        let anchor = TimeAnchor::new(12_000, 15_000);
        StructuredSummary {
            session_id: "session-1".into(),
            updated_at_ms: 99_000,
            block_count: 1,
            items: vec![SummaryItem {
                id: "i-0".into(),
                kind: ItemKind::Action,
                text: "下周完成对齐器压测".into(),
                owner: Some("张三".into()),
                deadline: Some("周五".into()),
                source_refs: vec![SourceRef {
                    block_index: 0,
                    anchor,
                    quote: "下周完成对齐器压测".into(),
                }],
            }],
        }
    }

    #[test]
    fn audio_compression_fits_one_hour_budget() {
        // 1 秒 16kHz i16 = 32000 字节；压缩后应为 8000 字节（8kHz μ-law）。
        let one_second = vec![1234i16; 16_000];
        let raw: Vec<u8> = one_second.iter().flat_map(|s| s.to_le_bytes()).collect();
        let compressed = compress_for_attachment(&raw);
        assert_eq!(compressed.len(), 8_000);
        // 1 小时 ≈ 28.8 MB，落在 PRD 20–30MB 目标区间。
        let hour_mb = compressed.len() as f64 * 3600.0 / 1024.0 / 1024.0;
        assert!((20.0..=30.0).contains(&hour_mb), "1h={hour_mb:.1}MB");
    }

    #[test]
    fn markdown_has_checklist_and_clickable_attachment() {
        let bundle = render_markdown(&sample());
        assert!(bundle.markdown.contains("## 行动项"));
        assert!(bundle.markdown.contains("- [ ] 下周完成对齐器压测"));
        assert!(bundle.markdown.contains("负责人：张三"));
        assert!(bundle.markdown.contains("截止：周五"));
        assert!(bundle
            .markdown
            .contains("[回听原话](./assets/session-1-audio.wav)"));
        assert_eq!(bundle.referenced_items, 1);
        assert_eq!(mmss(65_000), "01:05");
    }
}
