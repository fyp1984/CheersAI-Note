//! Opt-in native UI benchmark compiled only for the replay-uat test build.
use super::{
    capture::CaptureEvent,
    replay::{Clips, ReplayState},
};
use cheersai_note_core::{
    alignment::Word,
    live_doc::TranscribedBlock,
    types::{AlignmentLevel, SourceLabel, TimeAnchor},
};
use std::sync::Arc;
use tauri::{ipc::Channel, AppHandle, Manager};

pub fn enabled() -> bool {
    std::env::args_os().any(|s| s == "--replay-uat")
}

pub fn seed(app: &AppHandle, events: &Channel<CaptureEvent>) -> Result<u64, String> {
    let clips = Arc::new(Clips::new()?);
    let wav = include_bytes!("../../../../../tests/fixtures/alignment-zh.wav");
    let pcm: Vec<_> = wav[44..]
        .chunks_exact(2)
        .map(|c| i16::from_le_bytes([c[0], c[1]]))
        .collect();
    let id = clips.put(&pcm)?.to_string();
    *app.state::<ReplayState>()
        .0
        .lock()
        .map_err(|_| "会话不可用")? = Some(clips);
    let reference: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../../tests/fixtures/alignment-zh.json"
    ))
    .unwrap();
    let block = TranscribedBlock {
        speaker: SourceLabel::Them,
        anchor: TimeAnchor::new(0, pcm.len() as u64 / 16),
        text: reference["text"].as_str().unwrap().into(),
        alignment_level: AlignmentLevel::Segment,
        confidence: None,
        finalized: true,
        pcm: Vec::new(),
    };
    let words = reference["words"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| Word {
            text: w["text"].as_str().unwrap().into(),
            start_ms: w["start_ms"].as_u64().unwrap(),
            end_ms: w["end_ms"].as_u64().unwrap(),
            confidence: 1.0,
        })
        .collect();
    events
        .send(CaptureEvent::Block {
            block,
            clip_id: Some(id.clone()),
        })
        .map_err(|e| e.to_string())?;
    events
        .send(CaptureEvent::Aligned { id, words })
        .map_err(|e| e.to_string())?;
    Ok(0)
}
pub fn install(webview: &tauri::Webview, event: tauri::webview::PageLoadEvent) {
    if !enabled() || event != tauri::webview::PageLoadEvent::Finished {
        return;
    }
    if let Err(error) = webview.eval(include_str!("../../../../../scripts/native_replay_uat.js")) {
        eprintln!("Replay UAT failed to start: {error}");
        webview.app_handle().exit(1);
    }
}
#[tauri::command]
pub fn finish_replay_uat(app: AppHandle, timings: Vec<f64>, offset_ok: bool) {
    if !enabled() {
        return;
    }
    let valid = timings.len() == 10
        && timings
            .iter()
            .all(|v| v.is_finite() && *v >= 0.0 && *v < 300.0)
        && offset_ok;
    println!("native_click_to_audio_start_ms={timings:?} correct_offsets={offset_ok}");
    app.exit(if valid { 0 } else { 1 });
}

/// UAT-only：直接播种片段并返回 clip_id 与首词偏移，供 JS 通过 IPC 测回放延迟。
#[tauri::command]
pub fn uat_seed_clip(app: AppHandle) -> Result<serde_json::Value, String> {
    if !enabled() { return Err("UAT 未启用".into()); }
    let clips = Arc::new(Clips::new()?);
    let wav = include_bytes!("../../../../../tests/fixtures/alignment-zh.wav");
    let pcm: Vec<_> = wav[44..].chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]])).collect();
    let id = clips.put(&pcm)?.to_string();
    *app.state::<ReplayState>().0.lock().map_err(|_| "会话不可用")? = Some(clips);
    let reference: serde_json::Value = serde_json::from_str(include_str!("../../../../../tests/fixtures/alignment-zh.json")).unwrap();
    let first = reference["words"][0]["start_ms"].as_u64().unwrap_or(100) as f64 / 1000.0;
    Ok(serde_json::json!({ "id": id, "offset": first }))
}
