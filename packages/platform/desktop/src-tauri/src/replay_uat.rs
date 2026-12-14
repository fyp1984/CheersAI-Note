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
    let clips = Arc::new(Clips::new_in(root().join("assets"))?);
    let wav = include_bytes!("../../../../../tests/fixtures/alignment-zh.wav");
    let pcm: Vec<_> = wav[44..]
        .chunks_exact(2)
        .map(|c| i16::from_le_bytes([c[0], c[1]]))
        .collect();
    clips.put_track("system", &pcm, 16000)?;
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
    *app.state::<super::capture::UatChannel>().0.lock().unwrap() = Some(events.clone());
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
pub fn finish_replay_uat(
    app: AppHandle,
    timings: Vec<f64>,
    offset_ok: bool,
    failure: Option<String>,
) {
    if let Some(e) = failure {
        eprintln!("UAT failed {e}");
    }
    if !enabled() {
        return;
    }
    let valid = timings.len() == 10
        && timings
            .iter()
            .all(|v| v.is_finite() && *v >= 0.0 && *v < 300.0)
        && offset_ok;
    if let Ok(files) = std::fs::read_dir(root().join("audit")) {
        for f in files.flatten() {
            println!(
                "audit {}",
                std::fs::read_to_string(f.path()).unwrap_or_default()
            );
        }
    }
    println!("native_click_to_audio_start_ms={timings:?} correct_offsets={offset_ok}");
    app.exit(if valid { 0 } else { 1 });
}

pub fn root() -> &'static std::path::Path {
    static ROOT: std::sync::OnceLock<tempfile::TempDir> = std::sync::OnceLock::new();
    ROOT.get_or_init(|| {
        tempfile::Builder::new()
            .prefix("note-uat")
            .tempdir()
            .expect("UAT temporary directory")
    })
    .path()
}

#[tauri::command]
pub fn uat_seed_clip(app: AppHandle) -> Result<(), String> {
    if !enabled() {
        return Err("UAT 未启用".into());
    }
    let dir = root().join("assets-qa");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join("budget.txt"), "压测预算不超过三万元").map_err(|e| e.to_string())?;
    if let Some(path) = std::env::var_os("NOTE_TEST_PROFILE") {
        std::fs::copy(path, root().join("ollama-lan.json")).map_err(|e| e.to_string())?;
    }
    let privacy = app.state::<super::privacy::PrivacyState>();
    let vault = cheersai_note_core::kernel_zero::CryptoVault::unlock(
        cheersai_note_core::kernel_zero::CryptoVault::generate_key(),
    );
    *privacy.0.lock().unwrap() = Some(vault);
    Ok(())
}

#[tauri::command]
pub fn uat_clock(elapsed: f64, advanced: bool) {
    if enabled() {
        println!("first_playback_clock_ms={elapsed} advanced={advanced}");
    }
}

#[tauri::command]
pub fn uat_report(detail: String) {
    if enabled() {
        println!("native UAT {detail}");
    }
}
