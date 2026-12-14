//! # 知识层：本地检索（M1.6）
//!
//! MVP 用**确定性本地倒排索引**替代 BGE/sqlite-vec（PRD §06 候选技术，非强制）：
//! 零出域、可离线、可测、无需下载 1.28GB 之外的额外权重。检索结果保留
//! `doc_id + chunk_index`，供内核三「引用硬约束」回指（§02.3.5）。
//! 接口按 bytes 契约稳定；后续可替换为 embedding 实现而不改上层。

pub mod source;
use crate::{live_doc::TranscribedBlock, types::TimeAnchor};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KnowledgeChunk {
    pub doc_id: String,
    pub chunk_index: usize,
    pub text: String,
    pub anchor: TimeAnchor,
}

#[derive(Debug, Clone, Default)]
pub struct KnowledgeIndex {
    chunks: Vec<KnowledgeChunk>,
    inverted: HashMap<String, Vec<usize>>,
}

impl KnowledgeIndex {
    /// 从现场 block 蒸馏为检索块（每 finalized block 一个 chunk）。
    pub fn from_blocks(doc_id: &str, blocks: &[TranscribedBlock]) -> Self {
        let mut index = Self::default();
        for (i, block) in blocks.iter().enumerate() {
            if !block.finalized || block.text.trim().is_empty() {
                continue;
            }
            let chunk = KnowledgeChunk {
                doc_id: doc_id.to_string(),
                chunk_index: i,
                text: block.text.clone(),
                anchor: block.anchor,
            };
            for token in tokens(&chunk.text) {
                index.inverted.entry(token).or_default().push(i);
            }
            index.chunks.push(chunk);
        }
        index
    }

    pub fn len(&self) -> usize {
        self.chunks.len()
    }

    pub fn is_empty(&self) -> bool {
        self.chunks.is_empty()
    }

    /// 检索：query 与 chunk 的词重叠计数；稳定按 chunk_index 升序，取 top_n。
    pub fn search(&self, query: &str, top_n: usize) -> Vec<KnowledgeChunk> {
        if self.is_empty() || top_n == 0 {
            return Vec::new();
        }
        let mut scores: HashMap<usize, usize> = HashMap::new();
        for token in tokens(query) {
            if let Some(hits) = self.inverted.get(&token) {
                for &i in hits {
                    *scores.entry(i).or_insert(0) += 1;
                }
            }
        }
        let mut ranked: Vec<(usize, usize)> = scores.into_iter().collect();
        ranked.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        ranked
            .into_iter()
            .take(top_n)
            .filter_map(|(i, _)| self.chunks.get(i).cloned())
            .collect()
    }
}

/// 中文分词：单字 CJK + 相邻双字 bigram + 拉丁词（小写）。
/// 不引入外部分词依赖，保证离线可用。
pub fn tokens(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut latin = String::new();
    // 闭包同时向 latin/out 累积副作用，非纯过滤，clippy 的 filter 建议会改变语义。
    #[allow(clippy::unnecessary_filter_map)]
    let cjk: Vec<char> = text
        .chars()
        .filter_map(|c| {
            if c.is_alphanumeric() && !c.is_ascii() {
                Some(c)
            } else if c.is_ascii_alphanumeric() || c == '_' {
                latin.push(c.to_ascii_lowercase());
                None
            } else {
                if !latin.is_empty() {
                    out.push(std::mem::take(&mut latin));
                }
                None
            }
        })
        .collect();
    if !latin.is_empty() {
        out.push(latin);
    }
    for w in cjk.windows(2) {
        out.push(format!("{}{}", w[0], w[1]));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{AlignmentLevel, SourceLabel};

    #[test]
    fn from_blocks_and_search_keep_doc_id_and_chunk_index() {
        let blocks = vec![
            TranscribedBlock {
                speaker: SourceLabel::Them,
                anchor: TimeAnchor::new(0, 2000),
                text: "我们决定把对齐器压测提前".into(),
                alignment_level: AlignmentLevel::Word,
                confidence: None,
                finalized: true,
                pcm: Vec::new(),
            },
            TranscribedBlock {
                speaker: SourceLabel::Me,
                anchor: TimeAnchor::new(2000, 4000),
                text: "需要确认截止时间是周五".into(),
                alignment_level: AlignmentLevel::Word,
                confidence: None,
                finalized: true,
                pcm: Vec::new(),
            },
        ];
        let index = KnowledgeIndex::from_blocks("s1", &blocks);
        assert_eq!(index.len(), 2);
        let hits = index.search("对齐器压测", 2);
        assert!(!hits.is_empty());
        let first = &hits[0];
        assert_eq!(first.doc_id, "s1");
        assert_eq!(first.chunk_index, 0);
        assert_eq!(first.anchor, TimeAnchor::new(0, 2000));
    }
}
