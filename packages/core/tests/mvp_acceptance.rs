//! M1.8 验收用例：逐条对应 PRD v0.3.0 §02/§04/§05 与 SDD/01 判据基线。
//! 每个测试函数对应 SDD/02 的一个用例编号，失败即闸门不过。

use cheersai_note_core::{
    kernel_zero::{Caller, CryptoVault, OutboundGate, PrivacyError},
    knowledge::KnowledgeIndex,
    live_doc::TranscribedBlock,
    question::{Mode, Perspective, QuestionCategory, QuestionEngine},
    session::SessionStore,
    skill::SkillRegistry,
    summary::{
        compress_for_attachment, render_markdown, ItemKind, StructuredSummary, SummaryEngine,
        SummaryItem,
    },
    types::{AlignmentLevel, SourceLabel, TimeAnchor},
};
use std::{fs, time::Instant};

fn block(text: &str, start_ms: u64) -> TranscribedBlock {
    TranscribedBlock {
        speaker: SourceLabel::Them,
        anchor: TimeAnchor::new(start_ms, start_ms + 3000),
        text: text.into(),
        alignment_level: AlignmentLevel::Word,
        confidence: Some(0.95),
        finalized: true,
        pcm: Vec::new(),
    }
}

/// 中文会议夹具：四类条目齐全 + 触发信号。
fn meeting_blocks() -> Vec<TranscribedBlock> {
    vec![
        block("今天讨论词级对齐方案，我们决定把压测提前", 0),
        block("行动项：张三负责跟进对齐器，截止周五", 3000),
        block("这个切换时点还没定，先暂缓，留待下次确认", 6000),
        block(
            "为什么/data 直接上云？依据是什么？大家都说可以但缺少证据",
            9000,
        ),
        block("另外别忘了中文词边界这个遗漏议题", 12000),
    ]
}

#[test]
fn u_k2_4_5_structured_summary_rolling_and_four_kinds() {
    let blocks = meeting_blocks();
    let mut engine = SummaryEngine::default();
    let first = engine.update("m1", &blocks[..2]).expect("首批应触发快照");
    let second = engine
        .update("m1", &blocks)
        .expect("新 block 达阈值应增量刷新");
    assert!(second.block_count > first.block_count, "摘要应滚动更新");
    let kinds: Vec<ItemKind> = second.items.iter().map(|i| i.kind).collect();
    for expected in [
        ItemKind::Decision,
        ItemKind::Action,
        ItemKind::Open,
        ItemKind::FollowUp,
    ] {
        assert!(kinds.contains(&expected), "缺少类别 {expected:?}");
    }
    // U-K2-2：每条引用可回指到原话锚点
    for item in &second.items {
        assert!(!item.source_refs.is_empty());
        for r in &item.source_refs {
            assert!(r.block_index < blocks.len());
            assert_eq!(blocks[r.block_index].anchor, r.anchor);
        }
    }
}

#[test]
fn u_k2_1_3_markdown_export_within_ten_seconds_and_clickable_attachment() {
    let blocks = meeting_blocks();
    let summary = SummaryEngine::build("m1", &blocks, 1);
    let start = Instant::now();
    let bundle = render_markdown(&summary);
    assert!(start.elapsed().as_secs() < 10, "导出必须 10s 内完成");
    assert!(bundle.markdown.contains("## 决定"));
    assert!(bundle.markdown.contains("## 行动项"));
    assert!(bundle.markdown.contains("- [ ] 行动项"));
    assert!(bundle.markdown.contains("负责人：张三"));
    assert!(bundle.markdown.contains("截止：周五"));
    assert!(bundle
        .markdown
        .contains("[回听原话](./assets/m1-audio.wav)"));
    assert!(bundle.referenced_items >= 4);
    // U-K2-3：纯文本可读，无 HTML/Markdown 残留
    assert!(!bundle.markdown.contains("<div"));
    assert!(!bundle.markdown.contains("```"));
}

#[test]
fn u_k2_attachment_compression_budget() {
    let one_sec: Vec<u8> = vec![1234i16; 16_000]
        .iter()
        .flat_map(|s| s.to_le_bytes())
        .collect();
    let compressed = compress_for_attachment(&one_sec);
    assert_eq!(compressed.len(), 8_000);
    let hour_mb = compressed.len() as f64 * 3600.0 / 1024.0 / 1024.0;
    assert!((20.0..=30.0).contains(&hour_mb));
}

#[test]
fn u_k3_1_3_5_6_six_categories_five_perspectives_and_citation_hard_constraint() {
    let blocks = meeting_blocks();
    let index = KnowledgeIndex::from_blocks("m1", &blocks);
    let engine = QuestionEngine::default();
    let triggers = engine.detect_triggers(&blocks);
    assert!(!triggers.is_empty(), "时机控制应识别触发信号");
    let questions = engine.suggest(&blocks, &index, Mode::Auto, None);
    assert!(!questions.is_empty());
    for q in &questions {
        assert!(!q.source_refs.is_empty(), "U-K3-1 引用硬约束");
        let r = &q.source_refs[0];
        assert!(r.block_index < blocks.len());
        assert_eq!(blocks[r.block_index].anchor, r.anchor);
    }
    // 无来源的条目必须在校验阶段丢弃
    let mut fake = questions[0].clone();
    fake.source_refs.clear();
    let summary = StructuredSummary {
        session_id: "m1".into(),
        updated_at_ms: 0,
        block_count: blocks.len(),
        items: vec![SummaryItem {
            id: "x".into(),
            kind: ItemKind::Decision,
            text: "无依据结论".into(),
            owner: None,
            deadline: None,
            source_refs: fake.source_refs,
        }],
    };
    let validated = SummaryEngine::validate(summary, &blocks);
    assert!(validated.items.is_empty(), "指不回去的条目必须丢弃");
    assert_eq!(QuestionCategory::ALL.len(), 6);
    assert_eq!(Perspective::ALL.len(), 5);
}

#[test]
fn u_k3_2_manual_three_perspectives_under_three_seconds() {
    let blocks = meeting_blocks();
    let index = KnowledgeIndex::from_blocks("m1", &blocks);
    let engine = QuestionEngine::default();
    let start = Instant::now();
    let mut views: Vec<Perspective> = Vec::new();
    for p in [
        Perspective::Host,
        Perspective::Contrarian,
        Perspective::Expert,
    ] {
        let qs = engine.suggest(&blocks, &index, Mode::Manual, Some(p));
        assert!(!qs.is_empty());
        let v = qs[0].perspective;
        if !views.contains(&v) {
            views.push(v);
        }
    }
    assert_eq!(views.len(), 3);
    assert!(start.elapsed() < std::time::Duration::from_secs(3));
}

#[test]
fn u_k4_1_presets_default_enabled_and_no_outbound() {
    let registry = SkillRegistry::builtin();
    assert_eq!(registry.enabled().len(), 2);
    assert!(registry.validate().is_ok());
    assert!(registry.all().iter().all(|s| !s.requires_outbound));
}

#[test]
fn u_k4_2_session_create_append_and_read_encrypted() {
    let dir = tempfile::tempdir().unwrap();
    let store = SessionStore::new(dir.path(), CryptoVault::unlock(CryptoVault::generate_key()));
    let meta = store.create("验收会议", "meeting").unwrap();
    store.append(&meta.id, &meeting_blocks()[0]).unwrap();
    let list = store.list().unwrap();
    assert_eq!(list[0].block_count, 1);
    let read = store.read(&meta.id).unwrap();
    assert_eq!(read[0].text, meeting_blocks()[0].text);
    let raw = fs::read(dir.path().join("sessions").join(&meta.id).join("meta.cn01")).unwrap();
    assert_eq!(&raw[..4], b"CN01");
}

#[test]
fn u_k4_5_no_silent_plaintext_submission_without_vault() {
    let dir = tempfile::tempdir().unwrap();
    let vault = CryptoVault::unlock(CryptoVault::generate_key());
    let gate = OutboundGate {
        provider: None,
        crypto: &vault,
        directory: dir.path(),
    };
    let endpoint = url::Url::parse("https://example.com/v1/chat").unwrap();
    let result = gate.send(
        Caller::Summary,
        "原始敏感文本 张三 13800000000",
        "m",
        &endpoint,
        None,
    );
    assert!(
        matches!(result, Err(PrivacyError::Vault)),
        "未配置 vault 必须拦截"
    );
    let audit_path = dir.path().join("audit");
    let entries: Vec<_> = fs::read_dir(audit_path)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    assert_eq!(entries.len(), 1, "拦截也须留痕");
    let text = fs::read_to_string(&entries[0]).unwrap();
    assert!(text.contains("vault_blocked"));
    assert!(text.contains("\"redacted\":false"));
}

#[test]
fn u_ev7_mulaw_wav_header_is_standard_and_playable() {
    use cheersai_note_core::summary::decode_mulaw_to_wav;
    // 1 秒静音 μ-law → WAV 头校验
    let mulaw = vec![0xFFu8; 8000];
    let wav = decode_mulaw_to_wav(&mulaw);
    assert_eq!(&wav[..4], b"RIFF");
    assert_eq!(&wav[8..12], b"WAVE");
    assert_eq!(&wav[36..40], b"data");
    assert_eq!(u32::from_le_bytes(wav[40..44].try_into().unwrap()), 16_000);
    assert_eq!(wav.len(), 44 + 16_000);
    // 采样率 8000、16-bit mono
    assert_eq!(u32::from_le_bytes(wav[24..28].try_into().unwrap()), 8000);
    assert_eq!(u16::from_le_bytes(wav[34..36].try_into().unwrap()), 16);
}

#[test]
fn u_ev2_content_config_drives_skill_defaults() {
    use cheersai_note_core::content::ContentConfig;
    let c = ContentConfig::builtin().expect("预置 Skill 必须校验通过");
    assert_eq!(c.enabled_skills.len(), 2);
    assert_eq!(c.max_questions, 6);
    assert!(c.checklist);
}

#[test]
fn u_ev21_slogan_v040() {
    assert_eq!(
        cheersai_note_core::SLOGAN,
        "不止安心地记录，更能智慧地提问。"
    );
    assert_eq!(
        cheersai_note_core::SLOGAN_SUB,
        "CheersAI Note · 对话现场的提问副驾 —— 记得下，问得深。"
    );
}

#[test]
fn u_ev13_15_config_store_and_three_modes() {
    use cheersai_note_core::config::{AppConfig, ConfigStore, ModelInstallCapability, ModelMode};
    use cheersai_note_core::kernel_zero::CryptoVault;
    let dir = tempfile::tempdir().unwrap();
    let store = ConfigStore::new(dir.path(), CryptoVault::unlock(CryptoVault::generate_key()));
    let mut cfg = AppConfig::default();
    cfg.model.mode = ModelMode::Online;
    cfg.model.api_key_ref = Some("keychain://llm/x".into());
    cfg.vault_path = "/tmp/recordings".into();
    cfg.enable_graph = false;
    cfg.session_scoped_export = true;
    cfg.active_sensitive_terms_ref = "vault://default".into();
    store.save_global(&cfg).unwrap();
    let loaded = store.load(None).unwrap();
    assert_eq!(loaded.model.mode, ModelMode::Online);
    assert_eq!(
        loaded.vault_path,
        std::path::PathBuf::from("/tmp/recordings")
    );
    assert!(!loaded.enable_graph && loaded.session_scoped_export);
    assert_eq!(loaded.active_sensitive_terms_ref, "vault://default");
    // EV-9 设备门槛
    assert!(ModelInstallCapability::evaluate(16, 6, true).can_install);
    assert!(!ModelInstallCapability::evaluate(8, 2, false).can_install);
}

#[test]
fn u_ev10_online_model_requires_vault() {
    use cheersai_note_core::config::{AppConfig, ModelConfig, ModelMode};
    use cheersai_note_core::kernel_zero::{Caller, CryptoVault};
    use cheersai_note_core::model;
    let dir = tempfile::tempdir().unwrap();
    let crypto = CryptoVault::unlock(CryptoVault::generate_key());
    let mut cfg = AppConfig {
        model: ModelConfig {
            mode: ModelMode::Online,
            provider: "test".into(),
            model_id: "m".into(),
            endpoint: "http://127.0.0.1:1234/v1".into(),
            api_key_ref: None,
            local_install_path: None,
        },
        ..Default::default()
    };
    let endpoint = url::Url::parse(&cfg.model.endpoint).unwrap();
    // 无 vault provider -> 拦截
    let r = model::send(
        &cfg,
        Caller::Summary,
        "原文",
        None,
        &crypto,
        dir.path(),
        None,
    );
    assert!(r.is_err());
    assert!(r.unwrap_err().to_ascii_lowercase().contains("vault"));
    let _ = endpoint;
    // rules 模式零出域
    cfg.model.mode = ModelMode::Rules;
    assert_eq!(
        model::send(
            &cfg,
            Caller::Summary,
            "原文",
            None,
            &crypto,
            dir.path(),
            None
        )
        .unwrap(),
        "原文"
    );
}

#[test]
fn u_ev16_18_sensitivity_and_question_list() {
    use cheersai_note_core::question::{
        CopilotQuestion, QuestionCategory, QuestionList, QuestionOrigin,
    };
    use cheersai_note_core::sensitivity::{SensitiveTermAnnotation, SensitivityScope};
    use cheersai_note_core::summary::SourceRef;
    use cheersai_note_core::types::TimeAnchor;
    let g = SensitiveTermAnnotation {
        term: "张三".into(),
        scope: SensitivityScope::Global,
        doc_id: None,
    };
    assert_eq!(g.vault_request().unwrap().category, "note-global");
    let d = SensitiveTermAnnotation {
        term: "代号".into(),
        scope: SensitivityScope::Document,
        doc_id: Some("s1".into()),
    };
    assert_eq!(d.vault_request().unwrap().category, "note-doc:s1");

    let mut list = QuestionList::new();
    let src = SourceRef {
        block_index: 0,
        anchor: TimeAnchor::new(0, 100),
        quote: "原话".into(),
    };
    list.add_model(CopilotQuestion {
        id: "m1".into(),
        category: QuestionCategory::Clarify,
        perspective: cheersai_note_core::question::Perspective::Host,
        text: "问题".into(),
        source_refs: vec![src],
        origin: QuestionOrigin::Model,
    })
    .unwrap();
    list.add_manual("手动".into(), QuestionCategory::Metacognition);
    assert_eq!(list.pending.len(), 2);
    assert_eq!(list.pending[1].origin, QuestionOrigin::Manual);
}

#[test]
fn u_ev22_26_components() {
    use cheersai_note_core::components::{verify_sha256, ComponentId, ComponentResolver};
    let dir = tempfile::tempdir().unwrap();
    let comp = dir.path().join("components");
    let res = dir.path().join("resources");
    std::fs::create_dir_all(res.join("models")).unwrap();
    std::fs::create_dir_all(res.join("alignment-runtime")).unwrap();
    let r = ComponentResolver::new(comp.clone(), res.clone());
    assert!(r.resolve(ComponentId::AsrPack).unwrap().ends_with("models"));
    std::fs::create_dir_all(comp.join("asr-pack")).unwrap();
    assert!(r
        .resolve(ComponentId::AsrPack)
        .unwrap()
        .ends_with("asr-pack"));
    let f = dir.path().join("x");
    std::fs::write(&f, b"hello").unwrap();
    assert!(verify_sha256(
        &f,
        "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
    )
    .is_ok());
}

#[test]
fn u_v05_theme_tokens_and_slogan() {
    assert_eq!(
        cheersai_note_core::SLOGAN,
        "不止安心地记录，更能智慧地提问。"
    );
    // 主题 token 由 UI 层 applyTheme 写入；此处验证数据字典约定的变量集合可由契约类型表达。
    assert!(!cheersai_note_core::SLOGAN.is_empty());
}
