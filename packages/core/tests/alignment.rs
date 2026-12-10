use cheersai_note_core::{
    alignment::{on_timeline, Word},
    types::TimeAnchor,
};

#[test]
fn transforms_local_boundaries_and_rejects_incomplete_alignment() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../../../tests/fixtures/alignment-zh.json")).unwrap();
    let words: Vec<_> = fixture["words"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| Word {
            text: w["text"].as_str().unwrap().into(),
            start_ms: w["start_ms"].as_u64().unwrap(),
            end_ms: w["end_ms"].as_u64().unwrap(),
            confidence: 0.6,
        })
        .collect();
    let segment = TimeAnchor::new(42_000, 45_000);
    let text = fixture["text"].as_str().unwrap();
    let aligned = on_timeline(text, segment, words.clone()).unwrap();
    for (relative, absolute) in words.iter().zip(&aligned) {
        assert_eq!(relative.start_ms + segment.start_ms, absolute.start_ms);
        assert_eq!(relative.end_ms + segment.start_ms, absolute.end_ms);
    }
    assert!(on_timeline(text, segment, words[1..].to_vec()).is_none());
    let mut bad = words.clone();
    bad[1].start_ms = 0;
    assert!(on_timeline(text, segment, bad).is_none());
    let mut outside = words;
    outside.last_mut().unwrap().end_ms = 3001;
    assert!(on_timeline(text, segment, outside).is_none());
    assert!(on_timeline(text, segment, Vec::new()).is_none());
}
