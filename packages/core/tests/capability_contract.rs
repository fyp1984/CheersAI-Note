//! 行为契约测试：平台能力探测。
//!
//! 与移动端共用 `tests/fixtures/capability-contracts.json`（三端适配方案 §02 复用机制）。
//! 桌面端修 bug，移动端跟随——契约文件是唯一判据。

use std::collections::BTreeSet;

use cheersai_note_core::capability::{defaults_for, CapabilityLevel, CapabilityProfile, Platform};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
struct Fixture {
    version: u32,
    cases: Vec<Case>,
}

#[derive(Debug, Deserialize)]
struct Case {
    platform: Platform,
    expected_level: CapabilityLevel,
    expected: CapabilityProfile,
}

fn load() -> Fixture {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../tests/fixtures/capability-contracts.json"
    );
    let raw = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("读取契约失败 {path}: {e}"));
    serde_json::from_str(&raw).unwrap_or_else(|e| panic!("解析契约失败: {e}"))
}

#[test]
fn profiles_match_contract() {
    let fx = load();
    assert_eq!(fx.version, 1, "契约版本不受支持");
    for case in &fx.cases {
        let got = defaults_for(case.platform);
        assert_eq!(
            got, case.expected,
            "能力档案与契约不符：{:?}",
            case.platform
        );
        assert_eq!(
            got.level(),
            case.expected_level,
            "能力等级与契约不符：{:?}",
            case.platform
        );
    }
}

#[test]
fn contract_covers_every_platform() {
    let fx = load();
    let seen: BTreeSet<String> = fx
        .cases
        .iter()
        .map(|c| format!("{:?}", c.platform))
        .collect();
    for plat in ["Macos", "Windows", "Linux", "Android", "Ios", "Unknown"] {
        assert!(seen.contains(plat), "契约缺少平台用例：{plat}");
    }
}

/// 与 PRD 一票否决项一致：任何平台都不支持通话录音。
#[test]
fn no_platform_supports_call_recording() {
    for case in &load().cases {
        assert!(!case.expected.can_record_call, "{:?}", case.platform);
    }
}
