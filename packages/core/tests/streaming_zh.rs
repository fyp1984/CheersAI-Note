#![cfg(feature = "speech")]
use cheersai_note_core::{asr::SpeechLane, types::SourceLabel};
use std::path::Path;

#[test]
#[ignore = "requires checksummed models and the public WAV in streaming-zh.json"]
fn recognizes_public_speech_without_crossing_lanes() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let case: serde_json::Value =
        serde_json::from_str(include_str!("../../../tests/fixtures/streaming-zh.json")).unwrap();
    let path =
        std::env::var("CHEERSAI_TEST_WAV").expect("set CHEERSAI_TEST_WAV to verified fixture");
    let wave = sherpa_onnx::Wave::read(&path).unwrap();
    let mut them = SpeechLane::open(
        &root.join("models"),
        SourceLabel::Them,
        wave.sample_rate() as u32,
    )
    .unwrap();
    let mut me = SpeechLane::open(&root.join("models"), SourceLabel::Me, 16000).unwrap();
    let reference = cheersai_note_core::audio_pipeline::EchoReference::default();
    me.attach_reference(reference.clone());
    them.attach_reference(reference);
    let mut blocks = Vec::new();
    let offset = case["start_offset_ms"].as_u64().unwrap();
    let mut first_partial_ms = None;
    for (i, chunk) in wave.samples().chunks(320).enumerate() {
        them.feed(chunk, offset, &mut |b| blocks.push(b));
        me.feed(&[0.0; 320], offset, &mut |b| blocks.push(b));
        if first_partial_ms.is_none() && blocks.iter().any(|b| !b.finalized) {
            first_partial_ms = Some((i + 1) * 20);
        }
    }
    them.finish(offset, &mut |b| blocks.push(b));
    me.finish(offset, &mut |b| blocks.push(b));
    assert!(blocks.iter().any(|b| !b.finalized));
    assert!(blocks.iter().all(|b| b.speaker == SourceLabel::Them
        && b.anchor.start_ms >= offset
        && b.anchor.end_ms > b.anchor.start_ms));
    let result = blocks
        .iter()
        .filter(|b| b.finalized)
        .map(|b| b.text.as_str())
        .collect::<String>();
    println!(
        "public fixture: {result}, first partial at {:?} ms from start of WAV",
        first_partial_ms
    );
    for fragment in case["expected_fragments"].as_array().unwrap() {
        assert!(result.contains(fragment.as_str().unwrap()), "{result}");
    }
}
