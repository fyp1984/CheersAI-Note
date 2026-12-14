//! 知识库来源（CR-005 EV-19/20）：本地文件 / Obsidian vault 路径。
//!
//! MVP 范围内：直连本地 Obsidian vault 路径，读取 .md 作为提问来源；
//! 自研知识库列为后期增量（PRD §03），本模块只定义来源契约不实现索引。

use crate::{
    knowledge::KnowledgeIndex,
    live_doc::TranscribedBlock,
    types::{AlignmentLevel, SourceLabel, TimeAnchor},
};
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KnowledgeSourceKind {
    /// 当前会话 block（默认，始终存在）。
    SessionBlocks,
    /// 本地文件（单文件或目录）。
    LocalFiles,
    /// Obsidian vault（本地路径，读取 .md）。
    ObsidianVault,
    /// 自研知识库（后期增量，MVP 不可用）。
    BuiltinVault,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct KnowledgeSource {
    pub kind: KnowledgeSourceKind,
    /// 路径（LocalFiles/ObsidianVault 必填）。
    pub path: Option<String>,
    /// 已解析的文档数量（UI 明示）。
    pub document_count: usize,
}

/// 从本地目录扫描 .md 文件，构建 KnowledgeIndex（复用现有 chunk/引用机制）。
/// 每个文件作为一个 doc_id；chunk_index 为文件内分段序号；锚点为 0（文本来源无时间轴）。
pub fn index_local_markdown(dir: &Path, max_files: usize) -> Result<KnowledgeIndex, String> {
    if !dir.is_dir() {
        return Err(format!("知识库路径不是目录：{}", dir.display()));
    }
    let mut files: Vec<_> = fs::read_dir(dir)
        .map_err(|_| "无法读取知识库目录".to_string())?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("md"))
        .collect();
    files.sort();
    files.truncate(max_files);
    let mut blocks = Vec::new();
    for (fi, path) in files.iter().enumerate() {
        let text = fs::read_to_string(path).map_err(|_| "无法读取知识库文件".to_string())?;
        let doc_id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("doc")
            .to_string();
        // 按空行分段，每段作为一个 block；doc_id 编码进 text 前缀，便于回指。
        for (ci, para) in text
            .split("\n\n")
            .filter(|s| !s.trim().is_empty())
            .enumerate()
        {
            let start = (fi as u64) * 1_000_000 + (ci as u64) * 1000;
            blocks.push(TranscribedBlock {
                speaker: SourceLabel::Them,
                anchor: TimeAnchor::new(start, start + 900),
                text: format!("[doc:{doc_id}#{}] {}", ci, para.trim()),
                alignment_level: AlignmentLevel::Segment,
                confidence: None,
                finalized: true,
                pcm: Vec::new(),
            });
        }
    }
    Ok(KnowledgeIndex::from_blocks("local-kb", &blocks))
}

/// 自研知识库：MVP 不可用，明确返回未实现（EV-20）。
pub fn builtin_vault_status() -> KnowledgeSource {
    KnowledgeSource {
        kind: KnowledgeSourceKind::BuiltinVault,
        path: None,
        document_count: 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indexes_markdown_and_keeps_doc_ref() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("a.md"),
            "决定把对齐器压测提前\n\n行动项：张三跟进",
        )
        .unwrap();
        let index = index_local_markdown(dir.path(), 10).unwrap();
        let hits = index.search("对齐器", 3);
        assert!(!hits.is_empty());
        assert_eq!(hits[0].doc_id, "local-kb");
        // text 内含 doc:a# 回指标记
        assert!(hits[0].text.contains("doc:a#"));
    }

    #[test]
    fn rejects_non_directory() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("not-a-dir");
        fs::write(&f, "x").unwrap();
        assert!(index_local_markdown(&f, 10).is_err());
    }

    #[test]
    fn builtin_vault_is_future_only() {
        let s = builtin_vault_status();
        assert_eq!(s.kind, KnowledgeSourceKind::BuiltinVault);
        assert_eq!(s.document_count, 0);
    }
}
