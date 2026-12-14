//! 工作区命令层：把 core 的内核二/三/会话能力暴露给桌面 UI。
//!
//! 硬约束：本壳不调用任何大模型；摘要/提问默认走确定性本地引擎，出域仅经
//! `OutboundGate`（core 内）。所有会话与附件经 CryptoVault 加密落盘。

use cheersai_note_core::{
    content::ContentConfig,
    kernel_zero::CryptoVault,
    knowledge::KnowledgeIndex,
    live_doc::TranscribedBlock,
    question::{CopilotQuestion, Mode, Perspective, QuestionEngine},
    session::{SessionMeta, SessionStore},
    summary::{
        compress_for_attachment, decode_mulaw_to_wav, playable_name, render_markdown,
        StructuredSummary, SummaryEngine,
    },
    types::{AlignmentLevel, SourceLabel, TimeAnchor},
};
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Manager, State};

use super::{privacy::PrivacyState, replay::ReplayState};

pub struct Workspace {
    pub session_id: String,
    pub blocks: Vec<TranscribedBlock>,
    pub summary: SummaryEngine,
    pub store: Option<SessionStore>,
}

impl Default for Workspace {
    fn default() -> Self {
        Self {
            session_id: "live".into(),
            blocks: Vec::new(),
            summary: SummaryEngine::default(),
            store: None,
        }
    }
}

#[derive(Default)]
pub struct WorkspaceState(pub Mutex<Workspace>);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlockInput {
    pub speaker: SourceLabel,
    pub anchor: TimeAnchor,
    pub text: String,
    pub alignment_level: AlignmentLevel,
    pub confidence: Option<f32>,
    pub finalized: bool,
}

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map_err(|_| "无法访问应用数据目录".into())
}

fn crypto(privacy: &State<'_, PrivacyState>) -> Result<CryptoVault, String> {
    let slot = privacy.0.lock().map_err(|_| "锁状态异常")?;
    let vault = slot.as_ref().ok_or("请先解锁本地存储")?;
    Ok(CryptoVault::unlock(vault.clone_key()))
}

/// UI 收到 finalized block 后回写工作区（时间锚点来自内核一）。
#[tauri::command]
pub fn record_block(ws: State<'_, WorkspaceState>, input: BlockInput) -> Result<(), String> {
    if !input.finalized {
        return Ok(());
    }
    let mut w = ws.0.lock().map_err(|_| "工作区不可用")?;
    let block = TranscribedBlock {
        speaker: input.speaker,
        anchor: input.anchor,
        text: input.text,
        alignment_level: input.alignment_level,
        confidence: input.confidence,
        finalized: true,
        pcm: Vec::new(),
    };
    let dup = w
        .blocks
        .iter()
        .any(|b| b.anchor == block.anchor && b.text == block.text);
    if dup {
        return Ok(());
    }
    if let Some(store) = &w.store {
        store.append(&w.session_id, &block)?;
    }
    w.blocks.push(block);
    w.blocks.sort_by_key(|b| b.anchor.start_ms);
    Ok(())
}

/// 预置 Skill 内容配置（UI 显示"已启用"并按其标题渲染）。
#[tauri::command]
pub fn content_config() -> Result<ContentConfig, String> {
    ContentConfig::builtin()
}

#[tauri::command]
pub fn summary_state(ws: State<'_, WorkspaceState>) -> Option<StructuredSummary> {
    ws.0.lock().ok()?.summary.current().cloned()
}

/// 滚动摘要增量刷新（每 N block / 每 M ms 由引擎内控）。
#[tauri::command]
pub fn summary_refresh(ws: State<'_, WorkspaceState>) -> Result<Option<StructuredSummary>, String> {
    let mut w = ws.0.lock().map_err(|_| "工作区不可用")?;
    let Workspace {
        session_id,
        blocks,
        summary,
        ..
    } = &mut *w;
    Ok(summary.update(session_id, blocks))
}

#[tauri::command]
pub fn copilot_questions(
    ws: State<'_, WorkspaceState>,
    perspective: Option<String>,
    manual: bool,
) -> Result<Vec<CopilotQuestion>, String> {
    let w = ws.0.lock().map_err(|_| "工作区不可用")?;
    let index = KnowledgeIndex::from_blocks(&w.session_id, &w.blocks);
    let content = ContentConfig::builtin().map_err(|e| format!("预置 Skill 校验失败：{e}"))?;
    let engine = QuestionEngine::with_content(&content);
    let view = match perspective.as_deref() {
        Some("host") => Some(Perspective::Host),
        Some("contrarian") => Some(Perspective::Contrarian),
        Some("novice") => Some(Perspective::Novice),
        Some("expert") => Some(Perspective::Expert),
        Some("stakeholder") => Some(Perspective::Stakeholder),
        _ => None,
    };
    // PRD §02.3 验收2：手动「给 3 个不同视角的问题」→ 三个视角各取一条。
    if manual && view.is_none() {
        let mut out = Vec::new();
        for p in [
            Perspective::Host,
            Perspective::Contrarian,
            Perspective::Expert,
        ] {
            if let Some(q) = engine
                .suggest(&w.blocks, &index, Mode::Manual, Some(p))
                .into_iter()
                .next()
            {
                out.push(q);
            }
        }
        return Ok(out);
    }
    Ok(engine.suggest(
        &w.blocks,
        &index,
        if manual { Mode::Manual } else { Mode::Auto },
        view,
    ))
}

#[tauri::command]
pub fn session_create(
    app: AppHandle,
    privacy: State<'_, PrivacyState>,
    ws: State<'_, WorkspaceState>,
    title: String,
    scenario: String,
) -> Result<SessionMeta, String> {
    let store = SessionStore::new(&root(&app)?, crypto(&privacy)?);
    let meta = store.create(&title, &scenario)?;
    let mut w = ws.0.lock().map_err(|_| "工作区不可用")?;
    w.session_id = meta.id.clone();
    w.blocks.clear();
    w.summary = SummaryEngine::default();
    w.store = Some(store);
    Ok(meta)
}

#[tauri::command]
pub fn session_list(
    app: AppHandle,
    privacy: State<'_, PrivacyState>,
) -> Result<Vec<SessionMeta>, String> {
    let store = SessionStore::new(&root(&app)?, crypto(&privacy)?);
    store.list()
}

#[tauri::command]
pub fn session_open(
    app: AppHandle,
    privacy: State<'_, PrivacyState>,
    ws: State<'_, WorkspaceState>,
    id: String,
) -> Result<Vec<BlockInput>, String> {
    let store = SessionStore::new(&root(&app)?, crypto(&privacy)?);
    let blocks = store.read(&id)?;
    let mut w = ws.0.lock().map_err(|_| "工作区不可用")?;
    w.session_id = id;
    w.blocks = blocks.clone();
    w.summary = SummaryEngine::default();
    w.store = Some(store);
    Ok(blocks
        .into_iter()
        .map(|b| BlockInput {
            speaker: b.speaker,
            anchor: b.anchor,
            text: b.text,
            alignment_level: b.alignment_level,
            confidence: b.confidence,
            finalized: b.finalized,
        })
        .collect())
}

/// 导出 Markdown + 加密录音附件（PRD §02.2 验收1/3）。
#[tauri::command]
pub fn export_markdown(
    app: AppHandle,
    privacy: State<'_, PrivacyState>,
    replay: State<'_, ReplayState>,
    ws: State<'_, WorkspaceState>,
) -> Result<String, String> {
    let mut w = ws.0.lock().map_err(|_| "工作区不可用")?;
    let summary = {
        let Workspace {
            session_id,
            blocks,
            summary,
            ..
        } = &mut *w;
        summary
            .current()
            .cloned()
            .or_else(|| summary.update(session_id, blocks))
            .ok_or("暂无可导出的摘要")?
    };
    let bundle = render_markdown(&summary);
    let dir = app
        .path()
        .document_dir()
        .map_err(|_| "文稿目录不可用")?
        .join("CheersAI Note")
        .join(&w.session_id);
    fs::create_dir_all(dir.join("assets")).map_err(|_| "无法创建导出目录")?;
    let md = dir.join("summary.md");
    fs::write(&md, bundle.markdown).map_err(|_| "无法写入 Markdown")?;

    // 音频附件：本机聚合后 AES-GCM 加密落盘，密钥由用户掌握。
    let clips = replay
        .0
        .lock()
        .map_err(|_| "回听状态异常")?
        .clone()
        .ok_or("当前会话没有录音附件")?;
    let raw = clips.all_raw()?;
    let compressed = compress_for_attachment(&raw);
    let vault = crypto(&privacy)?;
    vault
        .save(
            &dir.join("assets").join(&bundle.attachment_name),
            w.session_id.as_bytes(),
            &compressed,
        )
        .map_err(|_| "无法加密保存录音附件")?;

    // EV-7：同目录写可播放 WAV 副本，Markdown 相对链接指向它。
    let wav = decode_mulaw_to_wav(&compressed);
    fs::write(dir.join("assets").join(playable_name(&w.session_id)), wav)
        .map_err(|_| "无法写入可播放附件")?;

    Ok(md.display().to_string())
}
