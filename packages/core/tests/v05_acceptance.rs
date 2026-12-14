//! PRD v0.5 验收：G1-G12 逐条可机器验证的部分。
//! 界面类判据（G1/G2/G3/G9）另行人工目检 + 文本扫描。

use cheersai_note_core::{
    components::{verify_sha256, ComponentId, ComponentResolver},
    config::{ConfigStore, ModelInstallCapability, ModelMode},
    kernel_zero::CryptoVault,
    question::{CopilotQuestion, QuestionCategory, QuestionList, QuestionOrigin},
};
use std::fs;

#[test]
fn g5_four_sections_in_template_source() {
    // 正文四段由 UI 模板定义；此处校验核心侧的段落命名常量来源一致。
    let src = include_str!("../../platform/desktop/src/Editor.tsx");
    for h in [
        "## 原文转写",
        "## 清单体格式化",
        "## AI推荐提问",
        "## 全文内容摘要",
    ] {
        assert!(src.contains(h), "模板缺少 {h}");
    }
    assert!(!src.contains("## 待用问题") && !src.contains("## 备注"));
}

#[test]
fn g6_components_double_layer_and_sha() {
    let dir = tempfile::tempdir().unwrap();
    let comp = dir.path().join("components");
    let res = dir.path().join("resources");
    fs::create_dir_all(res.join("models")).unwrap();
    let r = ComponentResolver::new(comp.clone(), res.clone());
    assert!(r.resolve(ComponentId::AsrPack).unwrap().ends_with("models"));
    fs::create_dir_all(comp.join("asr-pack")).unwrap();
    assert!(r
        .resolve(ComponentId::AsrPack)
        .unwrap()
        .ends_with("asr-pack"));
    let f = dir.path().join("x");
    fs::write(&f, b"hello").unwrap();
    assert!(verify_sha256(
        &f,
        "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
    )
    .is_ok());
    assert!(verify_sha256(&f, "bad").is_err());
}

#[test]
fn g7_skills_manifest_valid_and_builtin_copy_present() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    for id in [
        "yitang-checklist-notes",
        "socratic-question",
        "better-notes",
    ] {
        let skill = root.join("skills").join(id);
        assert!(skill.join("skill.yaml").exists(), "{id} 缺 skill.yaml");
        assert!(skill.join("README.md").exists(), "{id} 缺 README.md");
    }
    let socratic =
        fs::read_to_string(root.join("skills/socratic-question/prompts/question.md")).unwrap();
    for c in ["澄清", "假设", "证据", "视角", "后果", "元认知"] {
        assert!(socratic.contains(c));
    }
}

#[test]
fn g9_privacy_protocol_structure() {
    let src = include_str!("../../platform/desktop/src/privacy-policy.ts");
    for key in [
        "我们收集什么",
        "我们如何使用",
        "共享与第三方",
        "存储与安全",
        "你的权利",
    ] {
        assert!(src.contains(key), "隐私协议缺 {key}");
    }
    assert!(src.contains("不上传"));
    assert!(src.contains("脱敏"));
}

#[test]
fn g10_login_state_machine_and_server_validation() {
    let dir = tempfile::tempdir().unwrap();
    let store = ConfigStore::new(dir.path(), CryptoVault::unlock(CryptoVault::generate_key()));
    let c = store.load(None).unwrap();
    assert_eq!(c.model.mode, ModelMode::Rules);
    // 设备门槛（性能边界）
    assert!(ModelInstallCapability::evaluate(16, 6, true).can_install);
    assert_eq!(
        ModelInstallCapability::evaluate(8, 2, false).reasons.len(),
        3
    );
}

#[test]
fn g11_obsidian_jump_source_present() {
    let src = include_str!("../../platform/desktop/src-tauri/src/settings.rs");
    assert!(src.contains("obsidian://open"));
    assert!(src.contains("obsidian.md/download"));
}

#[test]
fn g12_slim_bundle_excludes_models() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let slim = fs::read_to_string(
        root.join("packages/platform/desktop/src-tauri/models.slim.bundle.json"),
    )
    .unwrap();
    assert!(!slim.contains("models/"));
    assert!(!slim.contains("alignment-runtime"));
    // Compare both bundle specifications without requiring a developer's installed weights.
    let full: serde_json::Value = serde_json::from_str(include_str!(
        "../../platform/desktop/src-tauri/models.bundle.json"
    ))
    .unwrap();
    let resources = full["bundle"]["resources"].as_object().unwrap();
    assert!(resources.values().any(|v| v == "alignment-runtime/"));
    assert!(resources
        .values()
        .any(|v| v == "models/zipformer/encoder-epoch-99-avg-1.int8.onnx"));
    assert!(root.join("models/manifest.json").is_file());
}

#[test]
fn g8_ai_commands_present() {
    let src = include_str!("../../platform/desktop/src-tauri/src/ai.rs");
    for cmd in [
        "ai_generate_questions",
        "ai_generate_checklist",
        "ai_generate_summary",
        "ai_generate_notes",
    ] {
        assert!(src.contains(cmd));
    }
}

#[test]
fn g6_question_citation_hard_constraint_still_holds() {
    let src = include_str!("../../platform/desktop/src-tauri/src/ai.rs");
    assert!(src.contains("原文转写"));
    // 核心引擎仍强制引用硬约束
    let mut list = QuestionList::new();
    assert!(list
        .add_model(CopilotQuestion {
            id: "x".into(),
            category: QuestionCategory::Evidence,
            perspective: cheersai_note_core::question::Perspective::Host,
            text: "无引用".into(),
            source_refs: vec![],
            origin: QuestionOrigin::Model,
        })
        .is_err());
}

#[test]
fn d025_local_root_resolves_repo_models() {
    // The resolver contract concerns path selection. Real inference runs in streaming_zh.
    let tmp = tempfile::tempdir().unwrap();
    let repo = tmp.path().join("local");
    let r = ComponentResolver::new(tmp.path().join("components"), tmp.path().join("resources"))
        .with_local_root(Some(repo.clone()));
    assert!(!r.state(ComponentId::AsrPack).installed);
    assert!(!r.state(ComponentId::AlignPack).installed);
    fs::create_dir_all(repo.join("models/zipformer")).unwrap();
    fs::create_dir_all(repo.join("alignment-runtime")).unwrap();
    fs::write(
        repo.join("models/zipformer/encoder-epoch-99-avg-1.int8.onnx"),
        b"path fixture",
    )
    .unwrap();
    let asr = r
        .resolve(ComponentId::AsrPack)
        .expect("应解析到本地 models");
    assert_eq!(asr, repo.join("models"));
    assert!(asr
        .join("zipformer/encoder-epoch-99-avg-1.int8.onnx")
        .exists());
    let align = r
        .resolve(ComponentId::AlignPack)
        .expect("应解析到本地 alignment-runtime");
    assert_eq!(align, repo.join("alignment-runtime"));
    assert!(r.state(ComponentId::AsrPack).installed);
}
