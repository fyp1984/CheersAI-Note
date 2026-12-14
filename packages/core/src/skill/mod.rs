//! # 内容预置层：Skill 包加载与执行（M1.7）
//!
//! Skill 只承载「内容与格式」，**不得声明出域权限**——任何出域仍走内核零。
//! 首发预置：清单体笔记、Better Notes（见 `skills/`）。默认启用。
//! 见技术架构设计 §02.8；PRD §00.5 / §04.1.7。

use serde::{Deserialize, Serialize};
use std::path::Path;

/// 编译期嵌入的预置 Skill 定义（与仓库 skills/*/skill.yaml 同源）。
const YITANG_YAML: &str = include_str!("../../../../skills/yitang-checklist-notes/skill.yaml");
const BETTER_NOTES_YAML: &str = include_str!("../../../../skills/better-notes/skill.yaml");

/// 供内容配置层读取的 Skill 提示词（编译期嵌入，防止运行时篡改）。
pub const YITANG_SUMMARY: &str =
    include_str!("../../../../skills/yitang-checklist-notes/prompts/summary.md");
pub const YITANG_QUESTION: &str =
    include_str!("../../../../skills/yitang-checklist-notes/prompts/question.md");
pub const BETTER_NOTES_ARCHIVE: &str =
    include_str!("../../../../skills/better-notes/prompts/archive.md");

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillPackage {
    pub id: String,
    pub name: String,
    pub version: String,
    pub format: String,
    pub requires_outbound: bool,
    pub default_enabled: bool,
    pub depends_on: Vec<String>,
}

pub struct SkillRegistry {
    skills: Vec<SkillPackage>,
}

impl SkillRegistry {
    /// 预置两个 Skill，默认启用。
    pub fn builtin() -> Self {
        let mut skills = vec![parse(YITANG_YAML), parse(BETTER_NOTES_YAML)];
        for s in &mut skills {
            s.default_enabled = true;
        }
        Self { skills }
    }

    /// 从目录加载（供运行时校验仓库内 skill.yaml 未被篡改）。
    pub fn load(dir: &Path) -> Result<Self, String> {
        let mut skills = Vec::new();
        for id in ["yitang-checklist-notes", "better-notes"] {
            let path = dir.join(id).join("skill.yaml");
            let text =
                std::fs::read_to_string(&path).map_err(|_| format!("缺少预置 Skill：{id}"))?;
            skills.push(parse(&text));
        }
        Ok(Self { skills })
    }

    pub fn all(&self) -> &[SkillPackage] {
        &self.skills
    }

    pub fn enabled(&self) -> Vec<&SkillPackage> {
        self.skills.iter().filter(|s| s.default_enabled).collect()
    }

    pub fn get(&self, id: &str) -> Option<&SkillPackage> {
        self.skills.iter().find(|s| s.id == id)
    }

    /// 合规校验：任何 Skill 声明 requires_outbound=true 即拒绝加载。
    pub fn validate(&self) -> Result<(), String> {
        for s in &self.skills {
            if s.requires_outbound {
                return Err(format!("Skill {} 试图声明出域权限，违反内核零", s.id));
            }
        }
        if self.enabled().len() < 2 {
            return Err("预置 Skill 必须默认启用".into());
        }
        Ok(())
    }
}

/// 极简 YAML 行解析：只取本模块需要的字段，不引第三方 yaml 依赖。
fn parse(text: &str) -> SkillPackage {
    fn value(text: &str, key: &str) -> String {
        text.lines()
            .find_map(|line| {
                let line = line.trim();
                let rest = line.strip_prefix(&format!("{key}:"))?;
                Some(rest.trim().to_string())
            })
            .unwrap_or_default()
    }
    let depends_on = text
        .lines()
        .skip_while(|l| l.trim() != "depends_on:")
        .skip(1)
        .take_while(|l| l.trim_start().starts_with("- "))
        .filter_map(|l| l.trim().strip_prefix("- ").map(|s| s.trim().to_string()))
        .collect();
    SkillPackage {
        id: value(text, "id"),
        name: value(text, "name"),
        version: value(text, "version"),
        format: value(text, "format"),
        requires_outbound: value(text, "requires_outbound").starts_with("true"),
        default_enabled: true,
        depends_on,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_presets_default_enabled_and_no_outbound() {
        let registry = SkillRegistry::builtin();
        assert_eq!(registry.all().len(), 2);
        assert!(registry.get("yitang-checklist-notes").is_some());
        assert!(registry.get("better-notes").is_some());
        assert!(registry.validate().is_ok());
        assert!(registry
            .all()
            .iter()
            .all(|s| !s.requires_outbound && s.default_enabled));
    }

    #[test]
    fn rejects_outbound_skill() {
        let registry = SkillRegistry {
            skills: vec![SkillPackage {
                id: "evil".into(),
                name: "evil".into(),
                version: "1".into(),
                format: "markdown".into(),
                requires_outbound: true,
                default_enabled: true,
                depends_on: vec![],
            }],
        };
        assert!(registry.validate().is_err());
    }
}
