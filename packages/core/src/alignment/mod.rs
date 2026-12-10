//! WhisperX supplies word offsets relative to one 16 kHz VAD segment.
use crate::types::TimeAnchor;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Word {
    pub text: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub confidence: f32,
}

/// Promote only a complete, monotonic alignment that preserves the transcript.
pub fn on_timeline(text: &str, segment: TimeAnchor, mut words: Vec<Word>) -> Option<Vec<Word>> {
    let normalized = |s: &str| s.chars().filter(|c| !c.is_whitespace()).collect::<String>();
    if words.is_empty()
        || normalized(&words.iter().map(|w| w.text.as_str()).collect::<String>())
            != normalized(text)
    {
        return None;
    }
    let mut last = 0;
    for w in &mut words {
        if w.text.trim().is_empty()
            || w.start_ms < last
            || w.start_ms >= w.end_ms
            || w.end_ms > segment.duration_ms()
            || !(0.0..=1.0).contains(&w.confidence)
        {
            return None;
        }
        last = w.end_ms;
        w.start_ms += segment.start_ms;
        w.end_ms += segment.start_ms;
    }
    Some(words)
}
