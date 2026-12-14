use crate::privacy::PrivacyState;
use cheersai_note_core::kernel_zero::CryptoVault;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::{
    fs,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tempfile::TempDir;

#[derive(Clone, Serialize, Deserialize)]
struct Track {
    source: String,
    id: String,
    rate: u32,
    samples: u64,
}
#[derive(Default)]
struct Recording {
    tracks: Vec<Track>,
    invalid: bool,
    pending: Vec<(Track, zeroize::Zeroizing<Vec<u8>>)>,
    saved: Option<PathBuf>,
}

use uuid::Uuid;

pub struct Clips {
    directory: PathBuf,
    _temp: Option<TempDir>,
    pub(crate) key: CryptoVault,
    /// 写入序号：保证 all_raw 按录音时间顺序拼接（原先按随机 UUID 排序 = 杂音）。
    seq: AtomicU64,
    recording: Mutex<Recording>,
}
impl Clips {
    fn ensure_saved(&self) -> Result<(), String> {
        let rec = self.recording.lock().map_err(|_| "录音状态异常")?;
        if rec.saved.is_none() || !rec.pending.is_empty() || rec.invalid {
            return Err("请先保存录音".into());
        }
        Ok(())
    }
    /// 临时会话（测试/兼容旧调用）。
    #[allow(dead_code)] // 保留供测试与旧调用兼容，生产路径走 new_in(audio_dir)
    pub fn new() -> Result<Self, String> {
        let td = tempfile::tempdir().map_err(|_| "无法创建本机会话目录")?;
        Ok(Self {
            directory: td.path().to_path_buf(),
            _temp: Some(td),
            key: CryptoVault::unlock(CryptoVault::generate_key()),
            seq: AtomicU64::new(0),
            recording: Mutex::default(),
        })
    }
    /// 持久化到指定目录（录音正常保存，进程退出不丢）。
    pub fn new_in(dir: PathBuf) -> Result<Self, String> {
        let dir = dir.join(Uuid::new_v4().to_string());
        fs::create_dir_all(&dir).map_err(|_| "无法创建录音目录".to_string())?;
        Ok(Self {
            directory: dir,
            _temp: None,
            key: CryptoVault::unlock(CryptoVault::generate_key()),
            seq: AtomicU64::new(0),
            recording: Mutex::default(),
        })
    }
    pub(crate) fn path(&self, id: Uuid) -> PathBuf {
        // 新写入的文件名带序号前缀；旧文件（纯 uuid 名）也能读取（见 find_path）。
        let exact = self.directory.join(format!("{id}"));
        if exact.exists() {
            return exact;
        }
        // 扫描带序号前缀的匹配文件
        if let Ok(rd) = fs::read_dir(&self.directory) {
            for e in rd.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                if name.ends_with(&id.to_string()) {
                    return e.path();
                }
            }
        }
        exact
    }
    fn seq_path(&self, id: Uuid) -> PathBuf {
        let n = self.seq.fetch_add(1, Ordering::SeqCst);
        self.directory.join(format!("{:010}-{id}", n))
    }
    pub fn put(&self, pcm: &[i16]) -> Result<Uuid, String> {
        let id = Uuid::new_v4();
        let raw: Vec<_> = pcm.iter().flat_map(|v| v.to_le_bytes()).collect();
        self.key
            .save(&self.seq_path(id), id.as_bytes(), &raw)
            .map_err(|e| e.to_string())?;
        Ok(id)
    }

    // Each capture worker submits its own continuous, native-rate mono stream.
    pub fn put_track(&self, source: &str, pcm: &[i16], rate: u32) -> Result<Uuid, String> {
        let mut recording = self.recording.lock().map_err(|_| "录音状态异常")?;
        if !matches!(source, "system" | "mic")
            || pcm.is_empty()
            || rate == 0
            || rate > 768000
            || recording.tracks.iter().any(|t| t.source == source)
            || recording.pending.iter().any(|(t, _)| t.source == source)
            || recording.saved.is_some()
        {
            recording.invalid = true;
            return Err("音轨为空、无效或重复".into());
        }
        let id = Uuid::new_v4();
        let raw = zeroize::Zeroizing::new(pcm.iter().flat_map(|v| v.to_le_bytes()).collect());
        recording.pending.push((
            Track {
                source: source.into(),
                id: id.to_string(),
                rate,
                samples: pcm.len() as u64,
            },
            raw,
        ));
        self.flush_tracks(&mut recording)?;
        Ok(id)
    }

    fn flush_tracks(&self, recording: &mut Recording) -> Result<(), String> {
        while let Some((track, raw)) = recording.pending.last() {
            let id = Uuid::parse_str(&track.id).map_err(|_| "音轨编号无效")?;
            self.key
                .save(
                    &self.directory.join(format!("{id}.track")),
                    id.as_bytes(),
                    raw,
                )
                .map_err(|e| format!("{} 音轨写入失败，请重试保存：{e}", track.source))?;
            let (saved, _) = recording.pending.pop().expect("pending track");
            recording.tracks.push(saved);
        }
        Ok(())
    }

    #[allow(dead_code)]
    pub fn put_master(&self, pcm: &[i16]) -> Result<Uuid, String> {
        self.put_track("system", pcm, 16000)
    }
    fn tracks(&self) -> Result<Vec<Track>, String> {
        let rec = self.recording.lock().map_err(|_| "录音状态异常")?;
        if rec.invalid || !rec.pending.is_empty() {
            return Err("连续音轨写入失败".into());
        }
        let mut tracks = rec.tracks.clone();
        tracks.sort_by_key(|t| t.source != "system");
        Ok(tracks)
    }
    pub fn master_or_all(&self) -> Result<Vec<u8>, String> {
        if let Some(t) = self.tracks()?.first() {
            return read_track(&self.key, &self.directory, t);
        }
        Err("尚无连续音轨，请等待录音停止".into())
    }
    pub fn read(&self, id: Uuid) -> Result<Vec<u8>, String> {
        self.key
            .read(&self.path(id), id.as_bytes())
            .map(|b| b.to_vec())
            .map_err(|_| "录音片段已失效".into())
    }

    // Legacy speech attachment. Never silently omit corrupted clips.
    pub fn all_raw(&self) -> Result<Vec<u8>, String> {
        let mut items = fs::read_dir(&self.directory)
            .map_err(|_| "无法读取片段")?
            .map(|e| e.map(|f| f.path()))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| "无法读取片段")?;
        items.sort();
        let mut out = Vec::new();
        for path in items {
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let Some((seq, id)) = name.split_once('-') else {
                continue;
            };
            if seq.len() != 10 || !seq.bytes().all(|b| b.is_ascii_digit()) {
                continue;
            }
            let id = Uuid::parse_str(id).map_err(|_| "片段编号损坏")?;
            out.extend_from_slice(
                &self
                    .key
                    .read(&path, id.as_bytes())
                    .map_err(|_| "录音片段损坏")?,
            );
        }
        if out.is_empty() {
            return Err("无录音片段".into());
        }
        Ok(out)
    }
}
#[derive(Default)]
pub struct ReplayState(pub Mutex<Option<Arc<Clips>>>);
impl ReplayState {
    // Caller holds the capture lock and has joined the owner and both writers.
    // Only an entirely empty session may be released without a successful save.
    pub(crate) fn finish_capture(&self) -> Result<bool, String> {
        let mut current = self.0.lock().map_err(|_| "回听状态异常")?;
        let Some(clips) = current.as_ref() else {
            return Ok(false);
        };
        let recording = clips.recording.lock().map_err(|_| "录音状态异常")?;
        if !recording.tracks.is_empty()
            || !recording.pending.is_empty()
            || recording.invalid
            || clips.seq.load(Ordering::Acquire) != 0
        {
            return Ok(true);
        }
        drop(recording);
        *current = None;
        Ok(false)
    }

    pub(crate) fn ensure_saved(&self) -> Result<(), String> {
        let current = self.0.lock().map_err(|_| "回听状态异常")?;
        if let Some(clips) = current.as_ref() {
            clips.ensure_saved()?;
        }
        Ok(())
    }

    pub(crate) fn release_after(
        &self,
        persist: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        let mut current = self.0.lock().map_err(|_| "回听状态异常")?;
        if let Some(clips) = current.as_ref() {
            if Arc::strong_count(clips) > 1 {
                return Err("录音仍在使用中".into());
            }
            clips.ensure_saved()?;
        }
        persist()?;
        *current = None;
        Ok(())
    }
}
#[tauri::command]
pub fn replay_pcm(
    privacy: tauri::State<'_, PrivacyState>,
    state: tauri::State<'_, ReplayState>,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    let _access = privacy.recording()?;
    let id = Uuid::parse_str(&id).map_err(|_| "片段编号无效")?;
    let clips = state
        .0
        .lock()
        .map_err(|_| "会话不可用")?
        .clone()
        .ok_or("当前会话没有录音")?;
    Ok(tauri::ipc::Response::new(clips.read(id)?))
}

/// 整段回放（反馈 Q6）：返回当前会话全部音频（i16 LE 原始 PCM）。
#[tauri::command]
pub fn replay_all(
    privacy: tauri::State<'_, PrivacyState>,
    state: tauri::State<'_, ReplayState>,
) -> Result<tauri::ipc::Response, String> {
    let _access = privacy.recording()?;
    let clips = state
        .0
        .lock()
        .map_err(|_| "会话不可用")?
        .clone()
        .ok_or("当前会话没有录音")?;
    Ok(tauri::ipc::Response::new(clips.master_or_all()?))
}

/// 主音轨采样率（前端播放用）。
#[tauri::command]
pub fn replay_master_rate(
    privacy: tauri::State<'_, PrivacyState>,
    state: tauri::State<'_, ReplayState>,
) -> Result<u64, String> {
    let _access = privacy.recording()?;
    let clips = state
        .0
        .lock()
        .map_err(|_| "录音状态异常")?
        .clone()
        .ok_or("没有录音")?;
    Ok(clips.tracks()?.first().ok_or("没有主轨")?.rate as u64)
}

/// Only explicit exports write unencrypted audio.
#[tauri::command]
pub async fn replay_export_wav(
    app: tauri::AppHandle,
    state: tauri::State<'_, ReplayState>,
    privacy: tauri::State<'_, PrivacyState>,
    path: String,
    note_path: Option<String>,
    source: Option<String>,
) -> Result<(), String> {
    let key = privacy.recording()?;
    let target = PathBuf::from(path);
    if !target
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("wav"))
    {
        return Err("请选择 WAV 文件".into());
    }
    let saved = note_path
        .map(|note| crate::notes::replay_index(&app, &note))
        .transpose()?;
    let current = state.0.lock().map_err(|_| "会话不可用")?.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (pcm, rate) = if let Some(index_path) = saved {
            let index = Index::load(&index_path, &key)?;
            let source = source.as_deref().unwrap_or("mix");
            let rate = index.rate(source).ok_or("该音源没有录音")?;
            (index.audio(&key, source, 0, index.duration())?, rate)
        } else {
            let clips = current.ok_or("当前会话没有录音")?;
            let tracks = clips.tracks()?;
            let t = match source.as_deref() {
                None => tracks.first(),
                Some(s) => tracks.iter().find(|t| t.source == s),
            }
            .ok_or("导出混音请提供 notePath")?;
            (read_track(&clips.key, &clips.directory, t)?, t.rate)
        };
        if pcm.len() > u32::MAX as usize - 36 {
            return Err("超过 WAV 容量".into());
        }
        let parent = target
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        fs::create_dir_all(parent).map_err(|_| "无法创建导出目录")?;
        use std::io::Write;
        let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|_| "无法创建 WAV")?;
        file.write_all(&pcm_i16_to_wav(&pcm, rate, 1))
            .and_then(|_| file.as_file().sync_all())
            .map_err(|_| "写入 WAV 失败")?;
        file.persist(target).map_err(|_| "保存 WAV 失败")?;
        Ok(())
    })
    .await
    .map_err(|_| "导出任务失败")?
}

fn pcm_i16_to_wav(pcm: &[u8], rate: u32, channels: u16) -> Vec<u8> {
    let data_len = pcm.len() as u32;
    let byte_rate = rate * channels as u32 * 2;
    let block_align = channels * 2;
    let mut out = Vec::with_capacity(44 + pcm.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    out.extend_from_slice(pcm);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn xrun_empty_session_unlocks_but_partial_and_pending_audio_stay_protected() {
        let state = ReplayState(Mutex::new(Some(Arc::new(Clips::new().unwrap()))));
        assert!(!state.finish_capture().unwrap());
        assert!(!state.finish_capture().unwrap());
        state.ensure_saved().unwrap();
        let clips = Arc::new(Clips::new().unwrap());
        clips.put_track("mic", &[1, -2, 3], 16000).unwrap();
        *state.0.lock().unwrap() = Some(clips.clone());
        assert!(state.finish_capture().unwrap());
        assert!(state.ensure_saved().is_err());
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("partial.replay");
        let key = CryptoVault::unlock(CryptoVault::generate_key());
        append(&path, &key, &clips, vec![], None).unwrap();
        assert_eq!(
            Index::load(&path, &key)
                .unwrap()
                .audio(&key, "mic", 0, 1)
                .unwrap()[..6],
            [1, 0, 254, 255, 3, 0]
        );
        state.ensure_saved().unwrap();
    }

    #[test]
    fn failed_tracks_survive_repeated_save_and_lock_attempts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.replay");
        let key = CryptoVault::unlock(CryptoVault::generate_key());
        let clips = Clips::new_in(dir.path().to_owned()).unwrap();
        // A regular file in place of the track directory forces real IO errors even as root.
        fs::remove_dir(&clips.directory).unwrap();
        fs::write(&clips.directory, b"blocked").unwrap();
        assert!(clips.put_track("system", &[123; 160], 16000).is_err());
        assert!(clips.put_track("mic", &[-42; 160], 16000).is_err());
        let state = ReplayState(Mutex::new(Some(Arc::new(clips))));
        assert!(state.finish_capture().unwrap());
        assert!(state.release_after(|| panic!("must not persist")).is_err());
        assert!(state.ensure_saved().is_err());
        {
            let guard = state.0.lock().unwrap();
            let clips = guard.as_ref().unwrap();
            assert!(append(&path, &key, clips, vec![], None).is_err());
            assert!(!path.exists());
            assert_eq!(clips.recording.lock().unwrap().pending.len(), 2);
            fs::remove_file(&clips.directory).unwrap();
            append(&path, &key, clips, vec![], None).unwrap();
            assert!(clips.recording.lock().unwrap().pending.is_empty());
        }
        assert!(state
            .release_after(|| Err("setting failed".into()))
            .is_err());
        assert!(state.0.lock().unwrap().is_some());
        state.release_after(|| Ok(())).unwrap();
        assert!(state.0.lock().unwrap().is_none());
        let bytes = fs::read(&path).unwrap();
        fs::write(&path, b"broken").unwrap();
        assert!(Index::load(&path, &key).is_err());
        fs::write(&path, bytes).unwrap();
        let index = Index::load(&path, &key).unwrap();
        for (source, value) in [("mic", -42i16), ("system", 123)] {
            assert_eq!(
                index.audio(&key, source, 0, 10).unwrap(),
                value.to_le_bytes().repeat(160)
            );
        }
    }

    #[test]
    fn restart_append_seek_and_mix() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_owned();
        let path = root.join(".test.md.replay");
        let secret = CryptoVault::generate_key();
        let key = CryptoVault::unlock(secret.clone());
        {
            let first = Clips::new_in(root.clone()).unwrap();
            first.put_track("system", &[100; 160], 16000).unwrap();
            first.put_track("mic", &[200; 240], 48000).unwrap();
            append(&path, &key, &first, vec![], Some(vec![4, 4])).unwrap();
            assert_eq!(
                append(&path, &key, &first, vec![], None).unwrap()["durationMs"],
                10
            );
            assert!(append(&root.join("other"), &key, &first, vec![], None).is_err());
        }
        drop(key);
        let key = CryptoVault::unlock(secret);
        let second = Clips::new_in(root).unwrap();
        second.put_track("system", &[50; 480], 48000).unwrap();
        let blocks = vec![
            json!({"speaker":"them","anchor":{"start_ms":1,"end_ms":8},"text":"test","words":[{"start_ms":2,"end_ms":6}]}),
        ];
        append(&path, &key, &second, blocks, None).unwrap();
        let mut index = Index::load(&path, &key).unwrap();
        assert_eq!(index.blocks[0]["anchor"]["start_ms"], 11);
        assert_eq!(index.blocks[0]["words"][0]["end_ms"], 16);
        assert_eq!(index.cuts, vec![4]);
        assert_eq!(
            index.audio(&key, "mix", 0, 5).unwrap(),
            300i16.to_le_bytes().repeat(240)
        );
        assert_eq!(index.audio(&key, "mic", 5, 20).unwrap(), vec![0; 1440]);
        assert_eq!(
            index.audio(&key, "system", 10, 20).unwrap(),
            50i16.to_le_bytes().repeat(160)
        );
        assert_eq!(
            index.audio(&key, "mix", 9, 11).unwrap(),
            [
                100i16.to_le_bytes().repeat(48),
                50i16.to_le_bytes().repeat(48)
            ]
            .concat()
        );
        index.persist(&path, &key, Some(vec![13, 4])).unwrap();
        assert_eq!(Index::load(&path, &key).unwrap().cuts, vec![4, 13]);
        assert!(Index::load(&path, &CryptoVault::unlock(CryptoVault::generate_key())).is_err());
        fs::write(second.directory.join("key.enc"), b"broken").unwrap();
        assert!(index.audio(&key, "mix", 0, 20).is_err());
    }

    #[test]
    fn reads_only_the_selected_clip_within_seek_budget() {
        let store = Clips::new().unwrap();
        let first = store.put(&[123; 16000]).unwrap();
        let pcm = vec![321i16; 25 * 16000];
        let second = store.put(&pcm).unwrap();
        let encrypted = std::fs::read(store.path(second)).unwrap();
        assert_eq!(&encrypted[..4], b"CN01");
        assert_eq!(&store.read(first).unwrap()[..2], &123i16.to_le_bytes());
        assert!(store.read(Uuid::new_v4()).is_err());
        let mut timings = Vec::new();
        for _ in 0..10 {
            let start = Instant::now();
            let raw = store.read(second).unwrap();
            timings.push(start.elapsed());
            assert_eq!(&raw[..2], &321i16.to_le_bytes());
            assert_eq!(raw.len(), pcm.len() * 2);
        }
        let max = timings.into_iter().max().unwrap();
        eprintln!("25-second clip: slowest local decrypt/read {max:?}");
        // 产品以 release 发布：release 实测约 6ms；debug 无优化约 300ms，
        // 不属于交付形态，故按构建档位设不同预算（验收以 release 为准）。
        let budget = if cfg!(debug_assertions) {
            Duration::from_millis(600)
        } else {
            Duration::from_millis(300)
        };
        assert!(max < budget, "slowest {max:?} exceeds {budget:?}");
    }

    #[test]
    fn all_raw_preserves_insertion_order() {
        let store = Clips::new().unwrap();
        let a = store.put(&[1i16; 8]).unwrap();
        let b2 = store.put(&[2i16; 8]).unwrap();
        let c = store.put(&[3i16; 8]).unwrap();
        let _ = (a, b2, c);
        let raw = store.all_raw().unwrap();
        let vals: Vec<i16> = raw
            .chunks_exact(2)
            .map(|c| i16::from_le_bytes([c[0], c[1]]))
            .collect();
        // 前 8 个应是 1，接着 8 个是 2，接着 8 个是 3（按写入顺序，非随机 UUID 顺序）
        assert_eq!(&vals[0..8], &[1i16; 8]);
        assert_eq!(&vals[8..16], &[2i16; 8]);
        assert_eq!(&vals[16..24], &[3i16; 8]);
    }

    #[test]
    fn attachment_excludes_master_and_reports_corruption() {
        let store = Clips::new().unwrap();
        let id = store.put(&[7; 8]).unwrap();
        store.put_master(&[9; 8]).unwrap();
        assert_eq!(store.all_raw().unwrap(), 7i16.to_le_bytes().repeat(8));
        fs::write(store.path(id), b"broken").unwrap();
        assert!(store.all_raw().is_err());
    }
    #[test]
    fn wav_header_is_valid() {
        let pcm = vec![0u8; 400]; // 200 samples
        let wav = pcm_i16_to_wav(&pcm, 48000, 1);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[36..40], b"data");
        // data chunk size = pcm len, file len = 44 + pcm
        assert_eq!(&wav[40..44], &(400u32).to_le_bytes());
        assert_eq!(wav.len(), 44 + 400);
        // 采样率字段
        assert_eq!(&wav[24..28], &(48000u32).to_le_bytes());
    }

    #[test]
    fn clips_new_in_persists_files() {
        let dir = tempfile::tempdir().unwrap();
        let store = Clips::new_in(dir.path().to_path_buf()).unwrap();
        let id = store.put(&[7i16; 16]).unwrap();
        let files: Vec<_> = std::fs::read_dir(dir.path()).unwrap().flatten().collect();
        assert_eq!(files.len(), 1, "录音文件应落盘到指定目录");
        assert!(store.read(id).is_ok());
    }
}

const INDEX_CONTEXT: &[u8] = b"note-replay-v1";
pub(crate) static WRITE: Mutex<()> = Mutex::new(());
#[derive(Serialize, Deserialize)]
struct Take {
    dir: PathBuf,
    start: u64,
    duration: u64,
    tracks: Vec<Track>,
}
#[derive(Default, Serialize, Deserialize)]
struct Index {
    takes: Vec<Take>,
    blocks: Vec<Value>,
    cuts: Vec<u64>,
    #[serde(default)]
    speakers: std::collections::BTreeMap<String, Vec<Value>>,
}
fn read_track(key: &CryptoVault, dir: &Path, t: &Track) -> Result<Vec<u8>, String> {
    let id = Uuid::parse_str(&t.id).map_err(|_| "音轨编号无效")?;
    let raw = key
        .read(&dir.join(format!("{id}.track")), id.as_bytes())
        .map_err(|_| "音轨缺失或损坏")?;
    if raw.len() as u64 != t.samples * 2 {
        return Err("音轨长度异常".into());
    }
    Ok(raw.to_vec())
}
fn shift(blocks: &mut [Value], offset: u64) -> Result<(), String> {
    for block in blocks {
        for key in ["startMs", "endMs", "start_ms", "end_ms"] {
            if let Some(v) = block.get_mut(key) {
                let ms = v
                    .as_u64()
                    .and_then(|x| x.checked_add(offset))
                    .ok_or("时间戳须为非负整数毫秒")?;
                *v = json!(ms);
            }
        }
        if let Some(anchor) = block.get_mut("anchor") {
            shift(std::slice::from_mut(anchor), offset)?
        }
        if let Some(words) = block.get_mut("words").and_then(Value::as_array_mut) {
            shift(words, offset)?
        }
    }
    Ok(())
}
impl Index {
    fn load(path: &Path, key: &CryptoVault) -> Result<Self, String> {
        if !path.try_exists().map_err(|_| "无法访问录音索引")? {
            return Ok(Self::default());
        }
        let data = key
            .read(path, INDEX_CONTEXT)
            .map_err(|_| "录音索引损坏或密钥不匹配")?;
        serde_json::from_slice(&data).map_err(|_| "录音索引格式异常".into())
    }
    fn duration(&self) -> u64 {
        self.takes.last().map_or(0, |t| t.start + t.duration)
    }
    fn info(&self) -> Value {
        let duration = self.duration();
        let tracks: Vec<_> = ["mix", "system", "mic"]
            .into_iter()
            .filter_map(|source| {
                let rate = self.rate(source)?;
                Some(json!({"source":source,"rate":rate,"durationMs":duration}))
            })
            .collect();
        json!({"tracks":tracks,"durationMs":duration,"blocks":self.blocks,"segments":self.blocks,"cuts":self.cuts,"speakers":self.speakers})
    }
    fn rate(&self, source: &str) -> Option<u32> {
        if source == "mix" {
            return self
                .takes
                .iter()
                .flat_map(|take| &take.tracks)
                .map(|t| t.rate)
                .max();
        }
        self.takes
            .iter()
            .flat_map(|s| &s.tracks)
            .find(|t| t.source == source)
            .map(|t| t.rate)
    }
    fn persist(
        &mut self,
        path: &Path,
        key: &CryptoVault,
        cuts: Option<Vec<u64>>,
    ) -> Result<Value, String> {
        if let Some(mut cuts) = cuts {
            cuts.sort_unstable();
            cuts.dedup();
            if cuts.iter().any(|&t| t == 0 || t >= self.duration()) {
                return Err("切点须在录音范围内".into());
            }
            self.cuts = cuts;
        }
        let bytes = zeroize::Zeroizing::new(serde_json::to_vec(self).map_err(|_| "无法编码索引")?);
        key.save(path, INDEX_CONTEXT, &bytes)
            .map_err(|_| "保存录音索引失败")?;
        Ok(self.info())
    }
    fn audio(
        &self,
        key: &CryptoVault,
        source: &str,
        start: u64,
        end: u64,
    ) -> Result<Vec<u8>, String> {
        let rate = self.rate(source).ok_or("该音源没有录音")? as u64;
        if start >= end || end > self.duration() {
            return Err("回听范围无效".into());
        }
        let first = start * rate / 1000;
        let last = end * rate / 1000;
        let mut out = Vec::new();
        let size = usize::try_from((last - first) * 2).map_err(|_| "音轨过长，请分段回听")?;
        out.try_reserve_exact(size)
            .map_err(|_| "内存不足，请分段回听")?;
        out.resize(size, 0u8);
        for take in &self.takes {
            if take.start >= end || take.start + take.duration <= start {
                continue;
            }
            if source != "mix" && !take.tracks.iter().any(|t| t.source == source) {
                continue;
            };
            let wrapped = key
                .read(
                    &take.dir.join("key.enc"),
                    take.dir
                        .file_name()
                        .ok_or("无效录音目录")?
                        .as_encoded_bytes(),
                )
                .map_err(|_| "无法恢复会话密钥")?;
            let mut secret = zeroize::Zeroizing::new([0u8; 32]);
            if wrapped.len() != 32 {
                return Err("会话密钥损坏".into());
            }
            secret.copy_from_slice(&wrapped);
            let session = CryptoVault::unlock(secret);
            for t in take
                .tracks
                .iter()
                .filter(|t| source == "mix" || t.source == source)
            {
                let pcm = read_track(&session, &take.dir, t)?;
                let base = take.start * rate / 1000;
                for i in first.max(base)..last.min((take.start + take.duration) * rate / 1000) {
                    let pos = (i - base) * u64::from(t.rate);
                    let j = (pos / rate) as usize * 2;
                    if j >= pcm.len() {
                        break;
                    }
                    let sample = |k| i64::from(i16::from_le_bytes([pcm[k], pcm[k + 1]]));
                    let a = sample(j);
                    let b = sample((j + 2).min(pcm.len() - 2));
                    let value = a + (b - a) * (pos % rate) as i64 / rate as i64;
                    let dst = ((i - first) * 2) as usize;
                    let prev = i16::from_le_bytes([out[dst], out[dst + 1]]);
                    let result = prev.saturating_add(value as i16);
                    out[dst..dst + 2].copy_from_slice(&result.to_le_bytes());
                }
            }
        }
        Ok(out)
    }
}
fn append(
    path: &Path,
    key: &CryptoVault,
    clips: &Clips,
    mut blocks: Vec<Value>,
    cuts: Option<Vec<u64>>,
) -> Result<Value, String> {
    let mut recording = clips.recording.lock().map_err(|_| "录音状态异常")?;
    clips.flush_tracks(&mut recording)?;
    if recording.invalid {
        return Err("连续音轨写入失败".into());
    }
    let tracks = recording.tracks.clone();
    if recording.saved.as_deref().is_some_and(|p| p != path) {
        return Err("本次录音已绑定其他笔记".into());
    }
    let mut index = Index::load(path, key)?;
    let dir = clips.directory.clone();
    if index.takes.iter().any(|s| s.dir == dir) {
        return Ok(index.info());
    }
    let duration = tracks
        .iter()
        .map(|t| (t.samples * 1000).div_ceil(t.rate as u64))
        .max()
        .ok_or("无连续音轨，请等待采集停止")?;
    let start = index.duration();
    shift(&mut blocks, start)?;
    key.save(
        &dir.join("key.enc"),
        dir.file_name().ok_or("无效录音目录")?.as_encoded_bytes(),
        clips.key.clone_key().as_slice(),
    )
    .map_err(|_| "无法保存会话密钥")?;
    index.takes.push(Take {
        dir,
        start,
        duration,
        tracks,
    });
    index.speakers.clear();
    index.blocks.extend(blocks);
    let info = index.persist(path, key, cuts)?;
    recording.saved = Some(path.to_owned());
    Ok(info)
}
#[tauri::command]
pub fn replay_save(
    app: tauri::AppHandle,
    state: tauri::State<'_, ReplayState>,
    privacy: tauri::State<'_, PrivacyState>,
    path: String,
    blocks: Option<Vec<Value>>,
    segments: Option<Vec<Value>>,
    cuts: Option<Vec<u64>>,
) -> Result<Value, String> {
    let key = privacy.recording()?;
    let _guard = WRITE.lock().map_err(|_| "录音锁异常")?;
    let path = crate::notes::replay_index(&app, &path)?;
    tauri::Manager::state::<crate::capture::CaptureState>(&app).ensure_idle()?;
    let clips = state
        .0
        .lock()
        .map_err(|_| "录音状态异常")?
        .clone()
        .ok_or("没有录音")?;
    append(
        &path,
        &key,
        &clips,
        blocks.or(segments).unwrap_or_default(),
        cuts,
    )
}
#[tauri::command]
pub fn replay_load(
    app: tauri::AppHandle,
    privacy: tauri::State<'_, PrivacyState>,
    path: String,
) -> Result<Value, String> {
    let key = privacy.recording()?;
    let _guard = WRITE.lock().map_err(|_| "录音锁异常")?;
    let path = crate::notes::replay_index(&app, &path)?;
    if !path.try_exists().map_err(|_| "无法访问录音索引")? {
        return Ok(Index::default().info());
    }
    Ok(Index::load(&path, &key)?.info())
}
#[tauri::command]
pub fn replay_update(
    app: tauri::AppHandle,
    privacy: tauri::State<'_, PrivacyState>,
    path: String,
    blocks: Option<Vec<Value>>,
    analysis: Option<Value>,
    cuts: Option<Vec<u64>>,
) -> Result<Value, String> {
    let key = privacy.recording()?;
    let _guard = WRITE.lock().map_err(|_| "录音锁异常")?;
    let path = crate::notes::replay_index(&app, &path)?;
    let mut index = Index::load(&path, &key)?;
    if index.takes.is_empty() {
        return Err("没有已保存的录音".into());
    }
    if let Some(blocks) = blocks {
        index.blocks = blocks
    }
    if let Some(result) = analysis {
        let source = result["source"].as_str().ok_or("缺少音源")?;
        if index.rate(source).is_none() || result["durationMs"].as_u64() != Some(index.duration()) {
            return Err("录音已改变，请重新分轨".into());
        }
        let turns = result["turns"].as_array().ok_or("分轨数据无效")?;
        index.speakers.insert(source.to_string(), turns.clone());
    }
    index.persist(&path, &key, cuts)
}
#[tauri::command]
pub async fn replay_audio(
    app: tauri::AppHandle,
    privacy: tauri::State<'_, PrivacyState>,
    path: String,
    source: Option<String>,
    start_ms: Option<u64>,
    end_ms: Option<u64>,
) -> Result<tauri::ipc::Response, String> {
    let key = privacy.recording()?;
    let path = crate::notes::replay_index(&app, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let index = Index::load(&path, &key)?;
        index
            .audio(
                &key,
                source.as_deref().unwrap_or("mix"),
                start_ms.unwrap_or(0),
                end_ms.unwrap_or(index.duration()),
            )
            .map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|_| "回听任务失败")?
}
