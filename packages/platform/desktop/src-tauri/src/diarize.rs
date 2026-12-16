//! Offline diarization of a saved note. No plaintext files or audio IPC to the webview.
use crate::{privacy::PrivacyState, replay};
use serde::{Deserialize, Serialize};
#[cfg(test)]
use std::io::Write;
use std::{
    path::PathBuf,
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::{AppHandle, Manager, State};
#[cfg(test)]
use zeroize::Zeroizing;

const WORKER: &str = include_str!("../../../../../scripts/diarize_worker.py");
const MISSING: &str = "未找到离线分轨组件，请配置含 alignment-runtime/diarize 的本地资源目录";
static BUSY: AtomicBool = AtomicBool::new(false);

struct Job;
impl Drop for Job {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::Release);
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Segment {
    pub speaker: u32,
    pub start: f64,
    pub end: f64,
}

fn runtime(app: &AppHandle) -> Result<PathBuf, String> {
    let mut roots = Vec::new();
    if cfg!(debug_assertions) {
        roots.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../../alignment-runtime"));
    }
    if let Some(rs) = app.try_state::<crate::components::ComponentStateResource>() {
        let resolver = rs.resolver.lock().unwrap_or_else(|e| e.into_inner());
        if let Ok(root) = resolver.resolve(cheersai_note_core::components::ComponentId::AlignPack) {
            roots.push(root);
        }
    }
    if let Ok(resources) = app.path().resource_dir() {
        roots.push(resources.join("alignment-runtime"));
    }
    roots
        .into_iter()
        .find(|root| {
            let dir = root.join("diarize");
            dir.join("segmentation.onnx").is_file()
                && dir.join("embedding.onnx").is_file()
                && dir.join("deps").is_dir()
        })
        .ok_or_else(|| MISSING.to_owned())
}

#[cfg(test)]
fn infer(root: PathBuf, rate: u32, pcm: Zeroizing<Vec<u8>>) -> Result<Vec<Segment>, String> {
    infer_stream(root, rate, pcm.len() as u64 / 2, |pipe| {
        pipe.write_all(&pcm).map_err(|_| "write".into())
    })
}
fn infer_stream(
    root: PathBuf,
    rate: u32,
    samples: u64,
    send: impl FnOnce(&mut std::process::ChildStdin) -> Result<(), String>,
) -> Result<Vec<Segment>, String> {
    let python = if cfg!(windows) {
        "python.exe"
    } else {
        "bin/python3.11"
    };
    let mut command = Command::new(root.join(python));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .args(["-I", "-B", "-c", WORKER])
        .arg(root.join("diarize"))
        .arg(rate.to_string())
        .arg(samples.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "无法启动本机分轨运行时")?;
    let sent = child
        .stdin
        .take()
        .is_some_and(|mut pipe| send(&mut pipe).is_ok());
    let output = child.wait_with_output().map_err(|_| "分轨进程异常")?;
    match output.status.code() {
        Some(0) if sent => {
            serde_json::from_slice(&output.stdout).map_err(|_| "分轨结果无效".into())
        }
        Some(2) => Err("分轨模型或运行库加载失败，请校验组件".into()),
        Some(3) => Err("录音数据不完整或采样率无效".into()),
        Some(4) => Err("录音超过分轨时长上限（4 小时）".into()),
        _ => Err("离线说话人分轨失败".into()),
    }
}

/// path uses the same saved Markdown note identifier as replay_load.
#[tauri::command]
pub async fn diarize(
    app: AppHandle,
    privacy: State<'_, PrivacyState>,
    path: String,
    source: Option<String>,
) -> Result<Vec<Segment>, String> {
    let access = privacy.recording()?;
    if BUSY.swap(true, Ordering::Acquire) {
        return Err("已有分轨任务正在运行".into());
    }
    let job = Job;
    let root = runtime(&app)?;
    let info = replay::replay_load(app.clone(), privacy.clone(), path.clone()).await?;
    let duration = info["durationMs"].as_u64().ok_or("录音时长无效")?;
    if duration > 4 * 3600 * 1000 {
        return Err("录音超过分轨时长上限（4 小时）".into());
    }
    let source = source.unwrap_or_else(|| "mix".to_owned());
    let rate = selected_rate(&info, &source)?;
    let index = crate::notes::replay_index(&app, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _job = job;
        infer_stream(root, rate as u32, duration * rate / 1000, |pipe| {
            replay::pipe_recording(&index, &access, &source, duration, pipe)
        })
    })
    .await
    .map_err(|_| "分轨任务异常")?
}

fn selected_rate(info: &serde_json::Value, source: &str) -> Result<u64, String> {
    let track = info["tracks"]
        .as_array()
        .ok_or("录音索引无效")?
        .iter()
        .find(|t| t["source"] == source)
        .ok_or("所选音源没有已保存的录音")?;
    track["rate"]
        .as_u64()
        .filter(|r| (1..=768000).contains(r))
        .ok_or_else(|| "采样率无效".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selected_source_only() {
        let info = serde_json::json!({"tracks":[{"source":"mix","rate":48000},
            {"source":"mic","rate":16000},{"source":"bad","rate":0}]});
        assert_eq!(selected_rate(&info, "mix").unwrap(), 48000);
        assert_eq!(selected_rate(&info, "mic").unwrap(), 16000);
        assert!(selected_rate(&info, "system").is_err());
        assert!(selected_rate(&info, "bad").is_err());
    }

    #[test]
    #[ignore = "requires DIARIZE_RUNTIME and DIARIZE_FIXTURES with sherpa test WAVs"]
    fn encrypted_speech() {
        let root = PathBuf::from(std::env::var_os("DIARIZE_RUNTIME").unwrap());
        let fixtures = PathBuf::from(std::env::var_os("DIARIZE_FIXTURES").unwrap());
        for (file, expected, factor) in [
            ("1-two-speakers-en.wav", 2, 3),
            ("0-four-speakers-zh.wav", 4, 1),
        ] {
            let wav = std::fs::read(fixtures.join(file)).unwrap();
            let data = wav.windows(4).position(|w| w == b"data").unwrap();
            let len = u32::from_le_bytes(wav[data + 4..data + 8].try_into().unwrap()) as usize;
            let samples: Vec<_> = wav[data + 8..data + 8 + len]
                .chunks_exact(2)
                .flat_map(|s| std::iter::repeat_n(i16::from_le_bytes([s[0], s[1]]), factor))
                .collect();
            let clips = replay::Clips::new().unwrap();
            let rate = 16000 * factor as u32;
            clips.put_track("system", &samples, rate).unwrap();
            let pcm = Zeroizing::new(clips.master_or_all().unwrap());
            let turns = infer(root.clone(), rate, pcm).unwrap();
            let mut speakers = std::collections::HashSet::new();
            let mut last = 0.;
            for turn in turns {
                assert!(last <= turn.start && turn.start < turn.end);
                assert!(turn.end <= samples.len() as f64 / rate as f64);
                last = turn.start;
                speakers.insert(turn.speaker);
            }
            assert_eq!(speakers.len(), expected);
        }
        assert!(infer(root, 16000, Zeroizing::new(vec![0; 32000]))
            .unwrap()
            .is_empty());
    }
}
