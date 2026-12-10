//! 敏感词标注（CR-005 EV-16/17）：选词 → 文档级/全局级 → 写入 Vault → 委托脱敏。
//!
//! Note 不自建词库：所有词经 Vault `/api/v1/sensitive-terms` 写入，词库本体在 Vault。
//! 文档级通过 category 前缀 `note-doc:<doc_id>` 区分；全局级用 `note-global`。

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SensitivityScope {
    /// 仅本文档生效。
    Document,
    /// 跨文档全局生效。
    Global,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SensitiveTermAnnotation {
    pub term: String,
    pub scope: SensitivityScope,
    /// 文档级时的 doc_id（全局级为 None）。
    pub doc_id: Option<String>,
}

impl SensitiveTermAnnotation {
    /// 构造 Vault `POST /api/v1/sensitive-terms` 的请求体字段。
    pub fn vault_request(&self) -> Result<VaultTermRequest, String> {
        let term = self.term.trim();
        if term.is_empty() {
            return Err("敏感词不能为空".into());
        }
        if term.chars().count() > 128 {
            return Err("敏感词过长（>128 字）".into());
        }
        let (category, description) = match self.scope {
            SensitivityScope::Global => (
                "note-global".to_string(),
                Some("CheersAI Note 全局敏感词".to_string()),
            ),
            SensitivityScope::Document => {
                let id = self.doc_id.as_ref().ok_or("文档级敏感词需 doc_id")?;
                (
                    format!("note-doc:{id}"),
                    Some(format!("CheersAI Note 文档级敏感词：{id}")),
                )
            }
        };
        Ok(VaultTermRequest {
            term: term.to_string(),
            category,
            description,
        })
    }
}

/// 与 Vault CreateSensitiveTermRequest 对齐（service-contracts）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VaultTermRequest {
    pub term: String,
    pub category: String,
    pub description: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_vault_request_by_scope() {
        let global = SensitiveTermAnnotation {
            term: "张三".into(),
            scope: SensitivityScope::Global,
            doc_id: None,
        };
        let r = global.vault_request().unwrap();
        assert_eq!(r.category, "note-global");
        assert_eq!(r.term, "张三");

        let doc = SensitiveTermAnnotation {
            term: " 项目代号 ".into(),
            scope: SensitivityScope::Document,
            doc_id: Some("s1".into()),
        };
        let r = doc.vault_request().unwrap();
        assert_eq!(r.term, "项目代号"); // trim
        assert_eq!(r.category, "note-doc:s1");
    }

    #[test]
    fn rejects_empty_and_doc_without_id() {
        let bad = SensitiveTermAnnotation {
            term: "  ".into(),
            scope: SensitivityScope::Global,
            doc_id: None,
        };
        assert!(bad.vault_request().is_err());
        let bad = SensitiveTermAnnotation {
            term: "x".into(),
            scope: SensitivityScope::Document,
            doc_id: None,
        };
        assert!(bad.vault_request().is_err());
    }
}
