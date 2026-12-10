//! AI 功能命令层（PRD §03.2 / Q1）：在线大模型经 OutboundGate→Vault 脱敏出域；
//! 无 Vault / 无在线配置时降级为本地确定性引擎（明示 engine 字段）。

use cheersai_note_core::{
    config::ModelMode,
    kernel_zero::{Caller, CryptoVault, RedactionProvider},
    knowledge::KnowledgeIndex,
    live_doc::TranscribedBlock,
    model,
    question::{Mode, Perspective, QuestionEngine},
    summary::SummaryEngine,
    types::{AlignmentLevel, SourceLabel, TimeAnchor},
};
use serde::Serialize;
use std::{fs, path::PathBuf};
use tauri::{AppHandle, Manager, State};

use super::privacy::PrivacyState;

#[derive(Debug, Serialize)]
pub struct AiResult {
    pub section: String,
    pub content: String,
    pub count: usize,
    pub engine: String,
}

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_local_data_dir().map_err(|_| "无法访问数据目录".into())
}

fn sections(content: &str) -> (String, String, String, String) {
    let (mut t, mut c, mut q, mut s) = (String::new(), String::new(), String::new(), String::new());
    let mut cur = "";
    for line in content.lines() {
        if line.starts_with("## 原文转写") { cur = "t"; continue; }
        if line.starts_with("## 清单体格式化") { cur = "c"; continue; }
        if line.starts_with("## AI推荐提问") { cur = "q"; continue; }
        if line.starts_with("## 全文内容摘要") { cur = "s"; continue; }
        match cur { "t" => { t.push_str(line); t.push('\n'); } "c" => { c.push_str(line); c.push('\n'); } "q" => { q.push_str(line); q.push('\n'); } "s" => { s.push_str(line); s.push('\n'); } _ => {} }
    }
    (t.trim().to_string(), c.trim().to_string(), q.trim().to_string(), s.trim().to_string())
}

fn to_blocks(text: &str) -> Vec<TranscribedBlock> {
    text.lines().filter(|l| !l.trim().is_empty() && !l.trim_start().starts_with('#'))
        .enumerate()
        .map(|(i, l)| TranscribedBlock {
            speaker: SourceLabel::Them,
            anchor: TimeAnchor::new(i as u64 * 3000, i as u64 * 3000 + 2500),
            text: l.trim().to_string(),
            alignment_level: AlignmentLevel::Segment,
            confidence: None,
            finalized: true,
            pcm: Vec::new(),
        }).collect()
}

fn prompt_for(task: &str, transcript: &str) -> String {
    let head = match task {
        "questions" => "你是苏格拉底式提问助手。基于下面的会议原文，按六类（澄清/假设/证据/视角/后果/元认知）各提出高质量问题。每条问题必须回指原文中的具体措辞，用「」引用。只输出编号问题清单，不要解释。",
        "checklist" => "你是会议纪要助手。把下面的会议原文整理为清单体：分为「决定 / 行动项 / 待定 / 追问」四类，每条一行，行动项注明负责人与截止（若有）。只输出 Markdown 清单。",
        _ => "你是会议纪要助手。用 3-6 句话写出下面会议原文的内容摘要，抓住关键决定与结论。只输出摘要正文。",
    };
    format!("{head}\n\n原文：\n{transcript}")
}

fn online_generate(app: &AppHandle, privacy: &State<'_, PrivacyState>, task: &str, transcript: &str) -> Option<String> {
    let slot = privacy.0.lock().ok()?;
    let vault = slot.as_ref()?;
    let key = vault.clone_key();
    let crypto = CryptoVault::unlock(key.clone());
    let store = cheersai_note_core::config::ConfigStore::new(&root(app).ok()?, CryptoVault::unlock(key));
    let cfg = store.load(None).ok()?;
    if cfg.model.mode != ModelMode::Online || cfg.model.endpoint.is_empty() { return None; }
    let port: u16 = fs::read_to_string(root(app).ok()?.join("vault-port")).ok()?.trim().parse().ok()?;
    let provider = RedactionProvider::loopback(port);
    if provider.health().is_err() { return None; }
    // 校验端点合法（model::send 内部会再次校验 scheme）
    cheer_url(&cfg.model.endpoint)?;
    let prompt = prompt_for(task, transcript);
    let key = crate::settings::model_key_read();
    model::send(&cfg, Caller::Copilot, &prompt, Some(&provider), &crypto, &root(app).ok()?, key.as_deref()).ok()
}

fn cheer_url(s: &str) -> Option<url::Url> { url::Url::parse(s).ok() }

fn generate(app: &AppHandle, privacy: &State<'_, PrivacyState>, task: &str, content: &str) -> Result<AiResult, String> {
    let (transcript, _, _, _) = sections(content);
    if transcript.is_empty() { return Err("「原文转写」段为空，无可依据的内容".into()); }
    let section = match task { "questions" => "AI推荐提问", "checklist" => "清单体格式化", _ => "全文内容摘要" };
    if let Some(text) = online_generate(app, privacy, task, &transcript) {
        if !text.trim().is_empty() {
            let count = text.lines().filter(|l| !l.trim().is_empty()).count();
            return Ok(AiResult { section: section.into(), content: text.trim().to_string(), count, engine: "online".into() });
        }
    }
    let blocks = to_blocks(&transcript);
    let (content, count) = match task {
        "questions" => {
            let index = KnowledgeIndex::from_blocks("note", &blocks);
            let qs = QuestionEngine::default().suggest(&blocks, &index, Mode::Auto, Some(Perspective::Host));
            let mut out = String::new();
            for (n, q) in qs.iter().take(6).enumerate() { out.push_str(&format!("{}. [{}] {}\n", n + 1, q.category.label(), q.text)); }
            (out.trim().to_string(), qs.len().min(6))
        }
        "checklist" => {
            let summary = SummaryEngine::build("note", &blocks, 1);
            use cheersai_note_core::summary::ItemKind::*;
            let mut out = String::new();
            for kind in [Decision, Action, Open, FollowUp] {
                let items: Vec<_> = summary.items.iter().filter(|i| i.kind == kind).collect();
                if items.is_empty() { continue; }
                out.push_str(&format!("### {}\n", kind.label()));
                for it in items { out.push_str(&format!("- {}\n", it.text)); }
            }
            (out.trim().to_string(), summary.items.len())
        }
        _ => {
            let summary = SummaryEngine::build("note", &blocks, 1);
            (format!("本次共 {} 段转写，形成 {} 条可回指要点。", blocks.len(), summary.items.len()), summary.items.len())
        }
    };
    Ok(AiResult { section: section.into(), content, count, engine: "rules".into() })
}

#[tauri::command]
pub fn ai_generate_questions(app: AppHandle, privacy: State<'_, PrivacyState>, content: String) -> Result<AiResult, String> {
    generate(&app, &privacy, "questions", &content)
}
#[tauri::command]
pub fn ai_generate_checklist(app: AppHandle, privacy: State<'_, PrivacyState>, content: String) -> Result<AiResult, String> {
    generate(&app, &privacy, "checklist", &content)
}
#[tauri::command]
pub fn ai_generate_summary(app: AppHandle, privacy: State<'_, PrivacyState>, content: String) -> Result<AiResult, String> {
    generate(&app, &privacy, "summary", &content)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sections_parses_four_sections() {
        let doc = "# T\n\n## 原文转写\n今天决定把压测提前\n\n## 清单体格式化\n\n## AI推荐提问\n\n## 全文内容摘要\n";
        let (t, c, q, s) = sections(doc);
        assert!(t.contains("压测提前"));
        assert!(c.is_empty() && q.is_empty() && s.is_empty());
    }
    #[test]
    fn fallback_questions_nonempty() {
        let doc = "# 会议\n\n## 原文转写\n这个方案大概可行，可能还要确认\n大家都觉得没问题\n\n## 清单体格式化\n\n## AI推荐提问\n\n## 全文内容摘要\n";
        let (t, _, _, _) = sections(doc);
        let blocks = to_blocks(&t);
        let index = KnowledgeIndex::from_blocks("note", &blocks);
        let qs = QuestionEngine::default().suggest(&blocks, &index, Mode::Auto, Some(Perspective::Host));
        assert!(!qs.is_empty());
    }
}

#[derive(Debug, Serialize)]
pub struct AiPrecheck {
    pub model_configured: bool,
    pub vault_ready: bool,
    pub message: String,
}

/// 生成前检查：是否配置大模型 + Vault 脱敏是否就绪（反馈：点提问前先校验）。
#[tauri::command]
pub fn ai_precheck(app: AppHandle, privacy: State<'_, PrivacyState>) -> AiPrecheck {
    let model_configured = {
        let ok = (|| {
            let slot = privacy.0.lock().ok()?;
            let vault = slot.as_ref()?;
            let key = vault.clone_key();
            let store = cheersai_note_core::config::ConfigStore::new(&root(&app).ok()?, CryptoVault::unlock(key));
            let cfg = store.load(None).ok()?;
            Some(cfg.model.mode == ModelMode::Online && !cfg.model.endpoint.is_empty() && !cfg.model.model_id.is_empty())
        })();
        ok.unwrap_or(false)
    };
    let vault_ready = {
        let port = fs::read_to_string(root(&app).ok().map(|p| p.join("vault-port")).unwrap_or_default()).ok()
            .and_then(|s| s.trim().parse::<u16>().ok());
        port.map(|p| RedactionProvider::loopback(p).health().is_ok()).unwrap_or(false)
    };
    let message = if !model_configured {
        "尚未配置大模型：请到「设置 → AI 与模型」填写服务端点、模型名与 API Key。".to_string()
    } else if !vault_ready {
        "文本需先脱敏：未检测到 CheersAI Vault 服务。请安装并启动 CheersAI-Vault，在「设置 → 隐私」完成连接后再生成。".to_string()
    } else {
        "ready".to_string()
    };
    AiPrecheck { model_configured, vault_ready, message }
}
