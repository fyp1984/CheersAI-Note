use crate::types::{AlignmentLevel, SourceLabel, TimeAnchor};
use serde::Serialize;

/// Segment on the shared monotonic session timeline. ASR does not supply calibrated confidence.
#[derive(Debug, Clone, Serialize)]
pub struct TranscribedBlock {
    pub speaker: SourceLabel,
    pub anchor: TimeAnchor,
    pub text: String,
    pub alignment_level: AlignmentLevel,
    pub confidence: Option<f32>,
    pub finalized: bool,
    /// Only final VAD segments retain mono 16 kHz PCM for local replay and alignment.
    #[serde(skip)]
    pub pcm: Vec<i16>,
}
