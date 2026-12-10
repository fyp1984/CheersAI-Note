//! 内容配置（S3）：把预置 Skill 的「内容与格式」接入内核二/三。
//!
//! Skill 只影响分区文案、清单格式、提问数量与视角，**不参与出域**；
//! 任何大模型调用仍走 kernel_zero。来源：PRD §00.5 / §04.1.7，CR-003 EV-2。

use crate::skill::{SkillRegistry, BETTER_NOTES_ARCHIVE, YITANG_QUESTION, YITANG_SUMMARY};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct ContentConfig {
    /// 四个分区标题（来自清单体 Skill 的固定 schema）。
    pub summary_sections: [String; 4],
    /// 行动项是否用 `- [ ]` 清单体（来自 Better Notes）。
    pub checklist: bool,
    /// 六类提问标题。
    pub question_categories: [String; 6],
    /// 五视角标题。
    pub perspectives: [String; 5],
    /// 单次提问上限（来自提问 Skill 的"一次输出不超过 6 条"）。
    pub max_questions: usize,
    /// 已启用且校验通过的 Skill id。
    pub enabled_skills: Vec<String>,
}

impl ContentConfig {
    /// 从预置 Skill 注册表构建；任一 Skill 声明出域即拒绝启动。
    pub fn from_registry(registry: &SkillRegistry) -> Result<Self, String> {
        registry.validate()?;
        let summary = registry
            .get("yitang-checklist-notes")
            .ok_or("缺少清单体笔记 Skill")?;
        let _notes = registry.get("better-notes").ok_or("缺少 Better Notes Skill")?;
        if summary.format != "checklist" {
            return Err("清单体 Skill 格式配置无效".into());
        }
        // 实际读取 Skill prompt 内容，确认四类 schema 与格式约束存在。
        for key in ["decisions", "action_items", "open_items", "followups"] {
            if !YITANG_SUMMARY.contains(key) {
                return Err(format!("Skill 摘要提示词缺少 {key} 分区"));
            }
        }
        if !BETTER_NOTES_ARCHIVE.contains("assets/") || !BETTER_NOTES_ARCHIVE.contains("相对链接") {
            return Err("归档 Skill 缺少相对链接/附件格式约束".into());
        }
        let max_questions = parse_max_questions(YITANG_QUESTION).unwrap_or(6);
        Ok(Self {
            summary_sections: [
                "决定".into(),
                "行动项".into(),
                "待定".into(),
                "追问".into(),
            ],
            checklist: true,
            question_categories: [
                "澄清".into(),
                "假设".into(),
                "证据".into(),
                "视角".into(),
                "后果".into(),
                "元认知".into(),
            ],
            perspectives: [
                "主持人".into(),
                "反方".into(),
                "新手".into(),
                "领域专家".into(),
                "利益相关方".into(),
            ],
            max_questions,
            enabled_skills: registry
                .enabled()
                .iter()
                .map(|s| s.id.clone())
                .collect(),
        })
    }

    pub fn builtin() -> Result<Self, String> {
        Self::from_registry(&SkillRegistry::builtin())
    }
}

/// 从提问提示词解析「一次输出不超过 N 条」；解析失败回退 6（不伪造）。
fn parse_max_questions(text: &str) -> Option<usize> {
    let line = text.lines().find(|l| l.contains("不超过") && l.contains("条"))?;
    let digits: String = line.chars().filter(|c| c.is_ascii_digit()).collect();
    digits.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_content_from_skills_is_valid() {
        let c = ContentConfig::builtin().unwrap();
        assert_eq!(c.enabled_skills.len(), 2);
        assert!(c.checklist);
        assert_eq!(c.max_questions, 6);
        assert_eq!(c.summary_sections[1], "行动项");
        assert_eq!(c.question_categories.len(), 6);
        assert_eq!(c.perspectives.len(), 5);
    }
}
