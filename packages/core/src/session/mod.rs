//! 最小会话列表（PRD §04.1.6）：新建、回看；会话数据加密落盘（内核零铁律3）。
//!
//! 写入模型（EV-5 性能修复）：元数据与每个 block 各自独立 AES-GCM 加密文件，
//! `append` 只写一个新文件（O(1)），不再重写整场会话（原 O(n²) 会让 2h 会议卡死）。
//! 重启后需用户解锁才能读取。不涉及团队协作/云同步（PRD §04.2 明确不做）。

use crate::{
    kernel_zero::CryptoVault,
    live_doc::TranscribedBlock,
    types::{AlignmentLevel, SourceLabel, TimeAnchor},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionMeta {
    pub id: String,
    pub title: String,
    pub scenario: String,
    pub created_ms: u64,
    pub block_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredBlock {
    speaker: SourceLabel,
    anchor: TimeAnchor,
    text: String,
    alignment_level: AlignmentLevel,
    confidence: Option<f32>,
    finalized: bool,
}

pub struct SessionStore {
    dir: PathBuf,
    crypto: CryptoVault,
    /// 每个 session 的下一个 block 序号缓存；首次访问时从磁盘 count 一次，后续 O(1)。
    seq_cache: Mutex<HashMap<String, usize>>,
}

impl SessionStore {
    pub fn new(dir: &Path, crypto: CryptoVault) -> Self {
        Self {
            dir: dir.join("sessions"),
            crypto,
            seq_cache: Mutex::new(HashMap::new()),
        }
    }

    fn next_seq(&self, id: &str) -> usize {
        let mut cache = self.seq_cache.lock().unwrap_or_else(|e| e.into_inner());
        *cache
            .entry(id.to_string())
            .or_insert_with(|| self.count_blocks(id))
    }

    fn session_dir(&self, id: &str) -> PathBuf {
        self.dir.join(id)
    }
    fn meta_path(&self, id: &str) -> PathBuf {
        self.session_dir(id).join("meta.cn01")
    }
    fn block_path(&self, id: &str, seq: usize) -> PathBuf {
        self.session_dir(id).join(format!("b{seq:08}.cn01"))
    }
    fn context(id: &str, name: &str) -> Vec<u8> {
        format!("{id}/{name}").into_bytes()
    }

    pub fn create(&self, title: &str, scenario: &str) -> Result<SessionMeta, String> {
        fs::create_dir_all(&self.dir).map_err(|_| "无法创建会话目录".to_string())?;
        let meta = SessionMeta {
            id: Uuid::new_v4().to_string(),
            title: if title.trim().is_empty() {
                "未命名会话".into()
            } else {
                title.into()
            },
            scenario: scenario.into(),
            created_ms: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0),
            block_count: 0,
        };
        fs::create_dir_all(self.session_dir(&meta.id))
            .map_err(|_| "无法创建会话目录".to_string())?;
        self.write_meta(&meta)?;
        Ok(meta)
    }

    fn write_meta(&self, meta: &SessionMeta) -> Result<(), String> {
        let bytes = serde_json::to_vec(meta).map_err(|_| "会话元数据序列化失败".to_string())?;
        self.crypto
            .save(
                &self.meta_path(&meta.id),
                &Self::context(&meta.id, "meta"),
                &bytes,
            )
            .map_err(|_| "会话元数据加密保存失败".to_string())
    }

    fn read_meta(&self, id: &str) -> Result<SessionMeta, String> {
        let raw = self
            .crypto
            .read(&self.meta_path(id), &Self::context(id, "meta"))
            .map_err(|_| "会话元数据已损坏或密钥不匹配".to_string())?;
        let mut meta: SessionMeta =
            serde_json::from_slice(&raw).map_err(|_| "会话元数据无效".to_string())?;
        // block_count 由 block 文件数派生，避免每次 append 重写 meta（EV-5 性能）。
        meta.block_count = self.count_blocks(id);
        Ok(meta)
    }

    fn count_blocks(&self, id: &str) -> usize {
        fs::read_dir(self.session_dir(id))
            .map(|it| {
                it.filter_map(Result::ok)
                    .filter(|e| {
                        e.path()
                            .file_name()
                            .and_then(|n| n.to_str())
                            .is_some_and(|n| n.starts_with('b') && n.ends_with(".cn01"))
                    })
                    .count()
            })
            .unwrap_or(0)
    }

    pub fn list(&self) -> Result<Vec<SessionMeta>, String> {
        if !self.dir.exists() {
            return Ok(Vec::new());
        }
        let mut out = Vec::new();
        for entry in fs::read_dir(&self.dir).map_err(|_| "无法读取会话目录".to_string())? {
            let path = entry.map_err(|_| "无法读取会话条目".to_string())?.path();
            if !path.is_dir() {
                continue;
            }
            let Some(id) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if let Ok(meta) = self.read_meta(id) {
                out.push(meta);
            }
        }
        out.sort_by_key(|entry| std::cmp::Reverse(entry.created_ms));
        Ok(out)
    }

    /// O(1) 追加：只写一个独立加密 block 文件，不重写 meta。
    /// 按时间锚点去重：同锚点+同文本视为重复。
    pub fn append(&self, id: &str, block: &TranscribedBlock) -> Result<(), String> {
        let stored = StoredBlock {
            speaker: block.speaker,
            anchor: block.anchor,
            text: block.text.clone(),
            alignment_level: block.alignment_level,
            confidence: block.confidence,
            finalized: block.finalized,
        };
        // 只检查最后一个 block（现场按时间顺序追加），避免 O(n) 全量比对。
        let seq = self.next_seq(id);
        if let Some(last_seq) = seq.checked_sub(1) {
            if let Ok(raw) = self.crypto.read(
                &self.block_path(id, last_seq),
                &Self::context(id, &format!("b{last_seq:08}")),
            ) {
                if let Ok(last) = serde_json::from_slice::<StoredBlock>(&raw) {
                    if last.anchor == stored.anchor && last.text == stored.text {
                        return Ok(());
                    }
                }
            }
        }
        let bytes = serde_json::to_vec(&stored).map_err(|_| "会话 block 序列化失败".to_string())?;
        self.crypto
            .save(
                &self.block_path(id, seq),
                &Self::context(id, &format!("b{seq:08}")),
                &bytes,
            )
            .map_err(|_| "会话 block 加密保存失败".to_string())?;
        if let Ok(mut cache) = self.seq_cache.lock() {
            cache.insert(id.to_string(), seq + 1);
        }
        Ok(())
    }

    pub fn read(&self, id: &str) -> Result<Vec<TranscribedBlock>, String> {
        let meta = self.read_meta(id)?;
        let mut out = Vec::with_capacity(meta.block_count);
        for seq in 0..meta.block_count {
            let raw = self
                .crypto
                .read(
                    &self.block_path(id, seq),
                    &Self::context(id, &format!("b{seq:08}")),
                )
                .map_err(|_| "会话 block 读取失败".to_string())?;
            let b: StoredBlock =
                serde_json::from_slice(&raw).map_err(|_| "会话 block 无效".to_string())?;
            out.push(TranscribedBlock {
                speaker: b.speaker,
                anchor: b.anchor,
                text: b.text,
                alignment_level: b.alignment_level,
                confidence: b.confidence,
                finalized: b.finalized,
                pcm: Vec::new(),
            });
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_append_list_read_encrypted() {
        let dir = tempfile::tempdir().unwrap();
        let key = CryptoVault::generate_key();
        let store = SessionStore::new(dir.path(), CryptoVault::unlock(key));
        let meta = store.create("晨会", "meeting").unwrap();
        let block = TranscribedBlock {
            speaker: SourceLabel::Them,
            anchor: TimeAnchor::new(100, 900),
            text: "决定把对齐器压测提前".into(),
            alignment_level: AlignmentLevel::Word,
            confidence: None,
            finalized: true,
            pcm: Vec::new(),
        };
        store.append(&meta.id, &block).unwrap();
        store.append(&meta.id, &block).unwrap(); // 去重
        let list = store.list().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].block_count, 1);
        let read = store.read(&meta.id).unwrap();
        assert_eq!(read.len(), 1);
        assert_eq!(read[0].text, "决定把对齐器压测提前");
        // 密文标记存在（AES-GCM 落盘）
        let raw = fs::read(store.meta_path(&meta.id)).unwrap();
        assert_eq!(&raw[..4], b"CN01");
    }

    #[test]
    fn append_is_oplog_constant_cost() {
        // 1000 次追加若仍为 O(n²) 会明显变慢；此测试只验证结构与计数正确。
        let dir = tempfile::tempdir().unwrap();
        let store = SessionStore::new(dir.path(), CryptoVault::unlock(CryptoVault::generate_key()));
        let meta = store.create("op log", "meeting").unwrap();
        for i in 0..1000u64 {
            let b = TranscribedBlock {
                speaker: SourceLabel::Them,
                anchor: TimeAnchor::new(i * 1000, i * 1000 + 500),
                text: format!("第{i}句"),
                alignment_level: AlignmentLevel::Word,
                confidence: None,
                finalized: true,
                pcm: Vec::new(),
            };
            store.append(&meta.id, &b).unwrap();
        }
        assert_eq!(store.read(&meta.id).unwrap().len(), 1000);
    }
}
