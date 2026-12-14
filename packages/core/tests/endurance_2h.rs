//! EV-5：长会议 2h+ 稳定性压测（PRD §05 可靠性）。
//! 以 1 block/秒 × 7200 注入摘要引擎与会话存储，验证无 panic、无数据丢失。

use cheersai_note_core::{
    kernel_zero::CryptoVault,
    live_doc::TranscribedBlock,
    session::SessionStore,
    summary::SummaryEngine,
    types::{AlignmentLevel, SourceLabel, TimeAnchor},
};
use std::time::Instant;

fn block(i: u64) -> TranscribedBlock {
    TranscribedBlock {
        speaker: if i.is_multiple_of(2) {
            SourceLabel::Them
        } else {
            SourceLabel::Me
        },
        anchor: TimeAnchor::new(i * 1000, i * 1000 + 900),
        // 每 5 个 block 注入一个可归类条目，模拟真实对话密度。
        text: match i % 5 {
            0 => format!("决定把第{i}项压测提前"),
            1 => format!("行动项：负责人张三跟进第{i}项，截止周五"),
            2 => format!("第{i}项待定，留待确认"),
            3 => format!("为什么第{i}项可能有问题？依据是什么"),
            _ => format!("这是第{i}段普通讨论内容"),
        },
        alignment_level: AlignmentLevel::Word,
        confidence: Some(0.9),
        finalized: true,
        pcm: Vec::new(),
    }
}

#[test]
fn two_hour_equivalent_session_is_stable() {
    let dir = tempfile::tempdir().unwrap();
    let store = SessionStore::new(dir.path(), CryptoVault::unlock(CryptoVault::generate_key()));
    let meta = store.create("2h 压测", "meeting").unwrap();
    let mut engine = SummaryEngine::default();
    let start = Instant::now();

    for i in 0..7200u64 {
        let b = block(i);
        store.append(&meta.id, &b).unwrap();
        // 摘要引擎每 10 个 block 刷新一次（2h 共 720 次）。
        if i % 10 == 0 {
            let _ = engine.update("2h", &[b]);
        }
    }

    let elapsed = start.elapsed();
    // 独立跑约 50s；并行编译/测试时机器争用会到 60s+。放宽到 90s，
    // 仍足以证明 append 为 O(1)（若为 O(n²) 会达到数分钟）。
    assert!(elapsed.as_secs() < 90, "2h 等价负载耗时过长：{elapsed:?}");
    let list = store.list().unwrap();
    assert_eq!(list[0].block_count, 7200);
    let read = store.read(&meta.id).unwrap();
    assert_eq!(read.len(), 7200);
    assert_eq!(read[7199].text, block(7199).text);
    eprintln!("2h equivalent: 7200 blocks in {elapsed:?}, all readable");
}
