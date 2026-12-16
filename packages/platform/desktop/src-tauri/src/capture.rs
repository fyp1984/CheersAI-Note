use super::{
    align,
    replay::{Clips, ReplayState},
};
use cheersai_note_core::{asr::SpeechLane, live_doc::TranscribedBlock, types::SourceLabel};
use cpal::{
    traits::{DeviceTrait, HostTrait, StreamTrait},
    Device, SampleFormat, SizedSample, Stream, SupportedStreamConfig,
};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, SyncSender},
        Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, Manager};

#[derive(Clone, serde::Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "lowercase")]
pub enum CaptureEvent {
    Block {
        #[serde(flatten)]
        block: TranscribedBlock,
        clip_id: Option<String>,
    },
    Aligned {
        id: String,
        words: Vec<cheersai_note_core::alignment::Word>,
    },
    PolicyPause,
    PolicyLimit(u64),
    Quality(String),
    Error(String),
    Stopped,
}

#[cfg(feature = "replay-uat")]
#[derive(Default)]
pub struct UatChannel(pub Mutex<Option<Channel<CaptureEvent>>>);
#[derive(Default)]
pub struct CaptureState(Mutex<Option<Session>>);
impl CaptureState {
    pub(crate) fn idle_guard(&self) -> Result<impl Drop + '_, String> {
        let guard = self.0.lock().map_err(|_| "采集状态不可用")?;
        if guard.is_some() {
            return Err("正在录音，暂时无法加载其他录音".into());
        }
        Ok(guard)
    }
    pub(crate) fn ensure_idle(&self) -> Result<(), String> {
        if self.0.lock().map_err(|_| "采集状态不可用")?.is_some() {
            return Err("请先停止录音".into());
        }
        Ok(())
    }
}
type PauseRequest = (bool, SyncSender<Result<(), String>>);
struct Session {
    control: mpsc::Sender<PauseRequest>,
    stop: Arc<AtomicBool>,
    owner: Option<JoinHandle<()>>,
}
impl Drop for Session {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(owner) = self.owner.take() {
            let _ = owner.join();
        }
    }
}

#[tauri::command]
pub async fn start_capture(
    app: tauri::AppHandle,
    state: tauri::State<'_, CaptureState>,
    note_path: String,
    microphone: bool,
    system_audio: Option<bool>,
    mandarin: Option<bool>,
    consent: bool,
    events: Channel<CaptureEvent>,
) -> Result<u64, String> {
    let access = app.state::<crate::privacy::PrivacyState>().recording()?;
    if !consent {
        return Err("请先取得参与者录音同意".into());
    }
    #[cfg(feature = "replay-uat")]
    {
        if super::replay_uat::enabled() {
            app.state::<ReplayState>().ensure_saved()?;
            return super::replay_uat::seed(&app, &events);
        }
    }
    let root = model_dir(&app)?;
    let managed = app.clone();
    let limit =
        tauri::async_runtime::spawn_blocking(move || crate::recording_policy::interval(&managed))
            .await
            .unwrap_or(None);
    let _ = events.send(CaptureEvent::PolicyLimit(limit.map_or(0, |d| d.as_secs())));
    let mut guard = state.0.lock().map_err(|_| "采集状态不可用")?;
    if guard
        .as_ref()
        .is_some_and(|s| s.owner.as_ref().is_some_and(|h| !h.is_finished()))
    {
        return Err("已有采集任务".into());
    }
    app.state::<ReplayState>().ensure_saved()?;
    guard.take();
    let stop = Arc::new(AtomicBool::new(false));
    let signal = stop.clone();
    let (ready, result) = mpsc::sync_channel(1);
    let audio_dir = crate::notes::audio_target_dir(&app)?;
    let mut store = Clips::new_in(audio_dir)?;
    store.bind(crate::notes::replay_index(&app, &note_path)?, access)?;
    let clips = Arc::new(store);
    let archive = clips.clone();
    let (control, commands) = mpsc::channel();
    let owner = thread::spawn(move || {
        let result = run(
            &root,
            (
                microphone,
                system_audio.unwrap_or(true),
                mandarin.unwrap_or(false),
            ),
            &signal,
            &events,
            &ready,
            archive,
            commands,
            limit,
        );
        if let Err(error) = result {
            let _ = ready.try_send(Err(error.clone()));
            let _ = events.send(CaptureEvent::Error(error));
        }
        let _ = events.send(CaptureEvent::Stopped);
    });
    let session = Session {
        control,
        stop,
        owner: Some(owner),
    };
    let clock = result.recv().map_err(|_| "采集线程意外退出")??;
    *app.state::<ReplayState>()
        .0
        .lock()
        .map_err(|_| "回听状态异常")? = Some(clips);
    *guard = Some(session);
    Ok(clock.elapsed().as_millis() as u64)
}
fn model_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if cfg!(debug_assertions) {
        return Ok(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../models"));
    }
    // EV-26：优先用户手动安装的 asr-pack（其目录结构与 models/ 一致：zipformer/ 等），
    // 否则回退旧全量包 resource_dir/models。
    if let Some(rs) = app.try_state::<crate::components::ComponentStateResource>() {
        let guard = rs.resolver.lock().unwrap_or_else(|e| e.into_inner());
        if let Ok(p) = guard.resolve(cheersai_note_core::components::ComponentId::AsrPack) {
            return Ok(p);
        }
    }
    Ok(app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("models"))
}
#[tauri::command]
pub async fn stop_capture(
    app: tauri::AppHandle,
    state: tauri::State<'_, CaptureState>,
) -> Result<bool, String> {
    #[cfg(feature = "replay-uat")]
    if super::replay_uat::enabled() {
        let events = app
            .state::<UatChannel>()
            .0
            .lock()
            .unwrap()
            .take()
            .ok_or("UAT channel missing")?;
        return events
            .send(CaptureEvent::Stopped)
            .map(|_| true)
            .map_err(|e| e.to_string());
    }
    let _ = state;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<CaptureState>();
        let mut guard = state.0.lock().map_err(|_| "采集状态不可用")?;
        drop(guard.take());
        app.state::<ReplayState>().finish_capture()
    })
    .await
    .map_err(|_| "录音停止任务异常")?
}

#[tauri::command]
pub async fn pause_capture(
    state: tauri::State<'_, CaptureState>,
    paused: bool,
) -> Result<(), String> {
    let control = state
        .0
        .lock()
        .map_err(|_| "采集状态异常")?
        .as_ref()
        .ok_or("没有录音任务")?
        .control
        .clone();
    let (tx, rx) = mpsc::sync_channel(1);
    control.send((paused, tx)).map_err(|_| "设备已停止")?;
    tauri::async_runtime::spawn_blocking(move || rx.recv().map_err(|_| "设备已停止")?)
        .await
        .map_err(|_| "设备已停止")?
}

// The RT callback only records pressure; UI notifications run on the owner thread.
#[derive(Default)]
struct Pressure {
    xrun: AtomicBool,
    dropped: AtomicBool,
    behind: AtomicBool,
    delivered: AtomicU64,
}
impl Pressure {
    fn report(&self, e: cpal::Error, fatal: &SyncSender<String>) {
        if e.kind() == cpal::ErrorKind::Xrun {
            self.xrun.store(true, Ordering::Release);
        } else {
            let _ = fatal.try_send(e.to_string());
        }
    }
}
#[derive(Default)]
struct Monitor {
    last: u64,
    stalled: Option<Instant>,
    warned: u8,
}
impl Monitor {
    fn check(
        &mut self,
        health: &Pressure,
        now: Instant,
        paused: bool,
        mut notify: impl FnMut(&'static str),
    ) -> bool {
        let count = health.delivered.load(Ordering::Acquire);
        let overrun = health.xrun.swap(false, Ordering::AcqRel);
        if count != self.last || paused {
            self.stalled = None;
        }
        self.last = count;
        if overrun && !paused {
            if self.warned & 1 == 0 {
                notify("音频设备短时过载，录音继续，请核对原音");
                self.warned |= 1;
            }
            let since = *self.stalled.get_or_insert(now);
            if now.duration_since(since) >= Duration::from_secs(3) {
                return false;
            }
        }
        if health.behind.load(Ordering::Acquire) && self.warned & 2 == 0 {
            notify("转写处理滞后，部分片段未转写，原音仍保留");
            self.warned |= 2;
        }
        if health.dropped.load(Ordering::Acquire) && self.warned & 4 == 0 {
            notify("采集丢帧，已按时间补静音，请核对原音");
            self.warned |= 4;
        }
        true
    }
}

struct Lane {
    pressure: Arc<Pressure>,
    monitor: Monitor,
    packets: Option<SyncSender<Packet>>,
    stream: Option<Stream>,
    worker: Option<JoinHandle<()>>,
}
impl Drop for Lane {
    fn drop(&mut self) {
        drop(self.stream.take());
        drop(self.packets.take());
        if let Some(w) = self.worker.take() {
            let _ = w.join();
        }
    }
}
enum Packet {
    Audio(u64, Vec<f32>, usize),
    Pause,
    End(u64),
}

struct SpeechPacket {
    reset: bool,
    at: u64,
    samples: Vec<f32>,
}

// A dedicated native-rate writer drains the device even while ASR decodes
// an entire sentence. Gaps in the ASR queue never truncate the original PCM.
const CHUNK_SECONDS: usize = 10;
struct ChunkWriter<F> {
    buffer: zeroize::Zeroizing<Vec<i16>>,
    offset: usize,
    limit: usize,
    write: F,
}
impl<F: FnMut(u64, &[i16]) -> Result<(), String>> ChunkWriter<F> {
    fn new(rate: u32, write: F) -> Self {
        Self {
            buffer: zeroize::Zeroizing::new(Vec::new()),
            offset: 0,
            limit: rate as usize * CHUNK_SECONDS,
            write,
        }
    }
    fn len(&self) -> usize {
        self.offset + self.buffer.len()
    }
    fn flush(&mut self) -> Result<(), String> {
        if self.buffer.is_empty() {
            return Ok(());
        }
        (self.write)(self.offset as u64, &self.buffer)?;
        self.offset += self.buffer.len();
        self.buffer.fill(0);
        self.buffer.clear();
        Ok(())
    }
    fn pad(&mut self, target: usize) -> Result<(), String> {
        while self.len() < target {
            self.buffer
                .resize((target - self.offset).min(self.limit), 0);
            if self.buffer.len() == self.limit {
                self.flush()?;
            }
        }
        Ok(())
    }
    fn push(&mut self, mut input: &[f32]) -> Result<(), String> {
        while !input.is_empty() {
            let n = input.len().min(self.limit - self.buffer.len());
            self.buffer
                .extend(input[..n].iter().map(|v| (v * 32768.).round() as i16));
            input = &input[n..];
            if self.buffer.len() == self.limit {
                self.flush()?;
            }
        }
        Ok(())
    }
}
fn archive(
    packets: mpsc::Receiver<Packet>,
    send: SyncSender<Option<SpeechPacket>>,
    health: &Pressure,
    rate: u32,
    write: impl FnMut(u64, &[i16]) -> Result<(), String>,
) -> Result<bool, String> {
    let mut track = ChunkWriter::new(rate, write);
    let mut reset = true;
    let mut received = false;
    let position = |ms: u64| (ms * u64::from(rate)).div_ceil(1000) as usize;
    for packet in packets {
        let (at, samples, lost) = match packet {
            Packet::Audio(at, samples, lost) => (at, samples, lost),
            Packet::Pause => {
                track.flush()?;
                let _ = send.try_send(None);
                reset = true;
                continue;
            }
            Packet::End(at) => {
                if received {
                    track.pad(position(at))?;
                }
                break;
            }
        };
        if samples.is_empty() {
            continue;
        }
        if lost > 0 {
            track.pad(track.len() + lost)?;
            health.dropped.store(true, Ordering::Release);
            reset = true;
        }
        if !reset && at > track_ms(track.len(), rate) + 10 {
            health.dropped.store(true, Ordering::Release);
            reset = true;
        }
        if reset {
            track.pad(position(at))?;
        }
        let start = track_ms(track.len(), rate);
        track.push(&samples)?;
        received = true;
        reset = send
            .try_send(Some(SpeechPacket {
                reset,
                at: start,
                samples,
            }))
            .is_err();
        if reset {
            health.behind.store(true, Ordering::Release);
        }
    }
    track.flush()?;
    Ok(received)
}

fn run(
    root: &Path,
    sources: (bool, bool, bool),
    stop: &Arc<AtomicBool>,
    events: &Channel<CaptureEvent>,
    ready: &SyncSender<Result<Instant, String>>,
    clips: Arc<Clips>,
    commands: mpsc::Receiver<PauseRequest>,
    limit: Option<Duration>,
) -> Result<(), String> {
    let host = cpal::default_host();
    let (mic, system, mandarin) = sources;
    if !(mic || system) {
        return Err("请选择录音来源".into());
    }
    let mut devices = Vec::new();
    if system {
        let output = host
            .default_output_device()
            .ok_or("没有可回采的系统输出设备")?;
        #[cfg(target_os = "macos")]
        if output.supports_input() {
            return Err(
                "当前输出设备同时提供输入，无法确认系统回采音源，请切换输出设备或选择仅麦克风"
                    .into(),
            );
        }
        let output_config = output.default_output_config().map_err(|e| e.to_string())?;
        devices.push((output, output_config, SourceLabel::Them));
    }
    if mic {
        let input = host.default_input_device().ok_or("没有可用的麦克风")?;
        let config = input.default_input_config().map_err(|e| e.to_string())?;
        devices.push((input, config, SourceLabel::Me));
    }
    // Both devices share recording time. None discards callbacks during setup/pause.
    let epoch = Arc::new(Mutex::new(None));
    let (errors, rx) = mpsc::sync_channel(1);
    let mut lanes = Vec::new();
    let reference =
        (mic && system).then(cheersai_note_core::audio_pipeline::EchoReference::default);
    let (jobs, aligned) = align::queue(root.to_path_buf(), clips.clone(), events.clone());
    for (device, config, speaker) in devices {
        let rate = config.sample_rate();
        let mut lane = SpeechLane::open_with_language(root, speaker, rate, mandarin)?;
        if !lane.has_sentence_model() && (matches!(speaker, SourceLabel::Them) || !system) {
            let _ = events.send(CaptureEvent::Error(
                "未加载整句复核模型，当前仅使用实时转写。请检查本地资源目录。".into(),
            ));
        }
        if let Some(r) = reference.clone() {
            lane.attach_reference(r);
        }
        let (tx, packets) = mpsc::sync_channel::<Packet>(128);
        let boundary = tx.clone();
        let pressure = Arc::new(Pressure::default());
        let stream = match config.sample_format() {
            SampleFormat::F32 => input::<f32>(
                &device,
                &config,
                epoch.clone(),
                tx,
                errors.clone(),
                pressure.clone(),
            ),
            SampleFormat::I16 => input::<i16>(
                &device,
                &config,
                epoch.clone(),
                tx,
                errors.clone(),
                pressure.clone(),
            ),
            SampleFormat::I32 => input::<i32>(
                &device,
                &config,
                epoch.clone(),
                tx,
                errors.clone(),
                pressure.clone(),
            ),
            _ => return Err("设备 PCM 格式暂不支持".into()),
        }?;
        let channel = events.clone();
        let cancel = stop.clone();
        let clips = clips.clone();
        let jobs = jobs.clone();
        let source = match speaker {
            SourceLabel::Them => "system",
            SourceLabel::Me => "mic",
        };
        let health = pressure.clone();
        let disk_failure = errors.clone();
        let worker = thread::spawn(move || {
            let (asr, audio) = mpsc::sync_channel::<Option<SpeechPacket>>(512);
            let transcript = channel.clone();
            let pieces = clips.clone();
            let recognizer = thread::spawn(move || {
                let channel = transcript;
                let clips = pieces;
                let mut origin = None;
                let mut emit = |mut block: TranscribedBlock| {
                    let clip = if block.finalized {
                        match clips.put(&block.pcm) {
                            Ok(id) => Some(id),
                            Err(err) => {
                                let _ = channel.send(CaptureEvent::Error(err));
                                None
                            }
                        }
                    } else {
                        None
                    };
                    block.pcm.clear();
                    let job = clip.map(|id| align::Job {
                        id,
                        text: block.text.clone(),
                        anchor: block.anchor,
                    });
                    if channel
                        .send(CaptureEvent::Block {
                            block,
                            clip_id: clip.map(|id| id.to_string()),
                        })
                        .is_err()
                    {
                        cancel.store(true, Ordering::Release);
                    } else if let Some(j) = job {
                        // Under sustained load the already published segment remains playable.
                        let _ = jobs.try_send(j);
                    }
                };
                for data in audio {
                    if data.as_ref().is_none_or(|p| p.reset) {
                        if let Some(start) = origin.take() {
                            lane.finish(start, &mut emit);
                            lane.reset();
                        }
                    }
                    if let Some(p) = data {
                        let offset = *origin.get_or_insert(p.at);
                        lane.feed(&p.samples, offset, &mut emit);
                    }
                }
                if let Some(start) = origin {
                    lane.finish(start, &mut emit);
                }
            });
            let track = archive(packets, asr, &health, rate, |offset, pcm| {
                clips.put_chunk(source, pcm, rate, offset).map(|_| ())
            });
            if let Err(err) = &track {
                let message = format!("{source} 音轨保存失败：{err}");
                let _ = channel.send(CaptureEvent::Error(message.clone()));
                let _ = disk_failure.try_send(message);
            }
            if recognizer.join().is_err() {
                health.behind.store(true, Ordering::Release);
            }
            if matches!(track, Ok(false)) {
                let _ = channel.send(CaptureEvent::Quality(format!(
                    "{}未收到音频，仅保留有数据的音轨",
                    if source == "mic" {
                        "麦克风"
                    } else {
                        "系统声"
                    }
                )));
                return;
            }
        });
        lanes.push(Lane {
            pressure,
            monitor: Monitor::default(),
            packets: Some(boundary),
            stream: Some(stream),
            worker: Some(worker),
        });
    }
    let clock = Instant::now();
    *epoch.lock().map_err(|_| "录音时钟异常")? = Some(clock);
    let mut paused_at = None;
    for lane in &lanes {
        lane.stream
            .as_ref()
            .unwrap()
            .play()
            .map_err(|e| e.to_string())?;
    }
    ready.send(Ok(clock)).map_err(|_| "采集已取消")?;
    let mut failure = None;
    let notify = |message: &str| {
        let _ = events.send(CaptureEvent::Quality(message.into()));
    };
    let mut window = crate::recording_policy::Window::default();
    while !stop.load(Ordering::Acquire) {
        let command = commands.try_recv().ok();
        let automatic = command.is_none()
            && paused_at.is_none()
            && limit.is_some()
            && epoch
                .lock()
                .map_err(|_| "录音时钟异常")?
                .is_some_and(|clock| window.due(clock.elapsed(), limit));
        if automatic || command.is_some() {
            let paused = command.as_ref().is_none_or(|c| c.0);
            let reply = command.map(|c| c.1);
            if paused == paused_at.is_some() {
                if let Some(reply) = reply {
                    let _ = reply.send(Ok(()));
                }
                continue;
            }
            {
                let mut active = epoch.lock().map_err(|_| "录音时钟异常")?;
                if paused {
                    paused_at = active.take().map(|start| start.elapsed());
                } else if let Some(elapsed) = paused_at.take() {
                    window.resume(elapsed);
                    *active = Some(Instant::now() - elapsed);
                }
            }
            let result = lanes.iter().try_for_each(|lane| {
                let stream = lane.stream.as_ref().ok_or("设备已停止")?;
                if paused {
                    stream.pause().map_err(|_| "无法暂停设备")?;
                    lane.packets
                        .as_ref()
                        .ok_or("设备已停止")?
                        .send(Packet::Pause)
                        .map_err(|_| "音轨已停止")?;
                } else {
                    stream.play().map_err(|_| "无法恢复设备")?;
                }
                Ok::<(), String>(())
            });
            if let Some(reply) = reply {
                let _ = reply.send(result.clone());
            } else if result.is_ok() {
                let _ = events.send(CaptureEvent::PolicyPause);
            }
            if let Err(err) = result {
                failure = Some(err);
                break;
            }
        }
        if let Ok(err) = rx.recv_timeout(Duration::from_millis(50)) {
            failure = Some(err);
            break;
        }
        if lanes.iter_mut().any(|l| {
            !l.monitor
                .check(&l.pressure, Instant::now(), paused_at.is_some(), notify)
        }) {
            failure = Some("音频设备持续过载，采集已停止".to_owned());
            break;
        }
    }
    // Stop all devices before draining either recognizer.
    let elapsed = epoch
        .lock()
        .map_err(|_| "录音时钟异常")?
        .take()
        .map(|start| start.elapsed())
        .or(paused_at)
        .unwrap_or_default();
    for lane in &mut lanes {
        drop(lane.stream.take());
    }
    for lane in &lanes {
        if let Some(tx) = &lane.packets {
            if tx.send(Packet::End(elapsed.as_millis() as u64)).is_err() && failure.is_none() {
                failure = Some("音轨已停止，请检查磁盘空间".into());
            }
        }
    }
    for l in &mut lanes {
        if let Some(worker) = l.worker.take() {
            if worker.join().is_err() {
                failure = Some("音轨已停止".into());
            }
        }
        l.monitor.check(&l.pressure, Instant::now(), false, notify);
    }
    drop(lanes);
    drop(jobs);
    if aligned.recv_timeout(Duration::from_secs(3)).is_err() {
        let _ = events.send(CaptureEvent::Error(
            "部分词级对齐未完成，保留句级回听".into(),
        ));
    }
    failure.map_or(Ok(()), Err)
}

fn track_ms(samples: usize, rate: u32) -> u64 {
    samples as u64 * 1000 / u64::from(rate)
}

#[cfg(test)]
fn pad_to(track: &mut Vec<i16>, at: u64, rate: u32) {
    let target = (at * u64::from(rate)).div_ceil(1000) as usize;
    if target > track.len() {
        track.resize(target, 0);
    }
}

fn input<T: SizedSample + cpal::Sample>(
    device: &Device,
    cfg: &SupportedStreamConfig,
    epoch: Arc<Mutex<Option<Instant>>>,
    tx: SyncSender<Packet>,
    error: SyncSender<String>,
    health: Arc<Pressure>,
) -> Result<Stream, String>
where
    f32: cpal::FromSample<T>,
{
    let count = cfg.channels() as usize;
    let overrun = error.clone();
    let activity = health.clone();
    let mut lost = 0;
    device
        .build_input_stream(
            cfg.config(),
            move |data: &[T], info| {
                let Ok(active) = epoch.lock() else { return };
                let Some(clock) = *active else { return };
                let ts = info.timestamp();
                let delay = ts.callback.duration_since(ts.capture);
                let at = clock.elapsed().saturating_sub(delay).as_millis() as u64;
                // Only collapse channels within this physical device.
                let mono = data
                    .chunks_exact(count)
                    .map(|frame| {
                        frame.iter().map(|v| v.to_sample::<f32>()).sum::<f32>() / count as f32
                    })
                    .collect();
                match tx.try_send(Packet::Audio(at, mono, lost)) {
                    Ok(()) => {
                        lost = 0;
                        activity.delivered.fetch_add(1, Ordering::Release);
                    }
                    Err(mpsc::TrySendError::Full(_)) => {
                        lost += data.len() / count;
                        activity.dropped.store(true, Ordering::Release);
                    }
                    Err(mpsc::TrySendError::Disconnected(_)) => {
                        let _ = overrun.try_send("音轨已停止".into());
                    }
                }
            },
            move |e| {
                health.report(e, &error);
            },
            None,
        )
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn xrun_is_nonfatal_and_cannot_obscure_device_loss() {
        let health = Pressure::default();
        let (errors, rx) = mpsc::sync_channel(1);
        let mut monitor = Monitor::default();
        let t = Instant::now();
        let mut warnings = Vec::new();
        for tick in 0..10 {
            health.report(cpal::ErrorKind::Xrun.into(), &errors);
            health.delivered.fetch_add(1, Ordering::Release);
            assert!(
                monitor.check(&health, t + Duration::from_secs(tick), false, |s| warnings
                    .push(s))
            );
        }
        assert_eq!(warnings.len(), 1);
        assert!(rx.try_recv().is_err());
        health.report(cpal::ErrorKind::DeviceNotAvailable.into(), &errors);
        assert!(rx.try_recv().is_ok());
    }

    #[test]
    fn xrun_stall_requires_repeated_pressure_without_progress_and_excludes_pause() {
        let health = Pressure::default();
        let mut monitor = Monitor::default();
        let start = Instant::now();
        let mut check = |seconds, paused| {
            health.xrun.store(true, Ordering::Release);
            monitor.check(
                &health,
                start + Duration::from_secs(seconds),
                paused,
                |_| {},
            )
        };
        assert!(check(0, false));
        assert!(check(10, true));
        assert!(check(11, false));
        assert!(check(13, false));
        assert!(!check(14, false));
    }

    fn run_archive(
        packets: Vec<Packet>,
        capacity: usize,
    ) -> (Vec<i16>, Vec<(u64, bool)>, Pressure) {
        let (tx, rx) = mpsc::sync_channel(packets.len());
        for p in packets {
            tx.send(p).unwrap();
        }
        drop(tx);
        let (out, asr) = mpsc::sync_channel(capacity);
        let health = Pressure::default();
        let mut samples = Vec::new();
        archive(rx, out, &health, 16000, |_, block| {
            samples.extend_from_slice(block);
            Ok(())
        })
        .unwrap();
        (
            samples.to_vec(),
            asr.into_iter().flatten().map(|p| (p.at, p.reset)).collect(),
            health,
        )
    }

    #[test]
    fn writer_boundaries_pause_and_tail() {
        let mut lengths = Vec::new();
        let mut pos = 0;
        let mut writer = ChunkWriter::new(44100, |at, pcm| {
            assert_eq!(at, pos);
            assert!(pcm.len() <= 441000);
            lengths.push(pcm.len());
            pos += pcm.len() as u64;
            Ok(())
        });
        writer.push(&vec![0.4; 441000 + 17]).unwrap();
        writer.flush().unwrap();
        writer.pad(441000 * 3 + 1).unwrap();
        writer.flush().unwrap();
        assert_eq!(lengths, [441000, 17, 441000, 440984]);
        assert_eq!(pos, 1323001);
    }
    #[test]
    fn archive_more_than_half_hour_with_pauses() {
        let (tx, rx) = mpsc::sync_channel(4);
        let source = thread::spawn(move || {
            for i in 0..2160 {
                if i == 905 {
                    tx.send(Packet::Pause).unwrap()
                }
                tx.send(Packet::Audio(i * 1000, vec![0.25; 16000], 0))
                    .unwrap();
            }
            tx.send(Packet::End(2160000)).unwrap();
        });
        let (st, sr) = mpsc::sync_channel(4);
        let drain = thread::spawn(move || for _ in sr {});
        let mut total = 0;
        let mut files = 0;
        assert!(archive(rx, st, &Pressure::default(), 16000, |at, buf| {
            assert_eq!(at, total);
            assert!(buf.len() <= 160000 && buf.iter().all(|v| *v == 8192));
            total += buf.len() as u64;
            files += 1;
            Ok(())
        })
        .unwrap());
        source.join().unwrap();
        drain.join().unwrap();
        assert_eq!(total, 34560000);
        assert_eq!(files, 217);
        println!("36min accelerated capture writer: {total} samples, {files} parts; pause at 905s, no gaps");
    }
    #[test]
    fn xrun_device_gap_padding_and_seek_stay_in_sync() {
        let (samples, anchors, health) = run_archive(
            vec![
                Packet::Audio(0, vec![0.25; 160], 0),
                Packet::Audio(15, vec![0.5; 160], 80),
                Packet::Pause,
                Packet::Audio(25, vec![-0.25; 160], 0),
                Packet::Audio(200, vec![0.75; 160], 0),
                Packet::End(230),
            ],
            8,
        );
        assert!(health.dropped.load(Ordering::Acquire));
        assert_eq!(anchors, [(0, true), (15, true), (25, true), (200, true)]);
        assert_eq!(samples.len(), 230 * 16);
        assert!(samples[160..240].iter().all(|&s| s == 0));
        assert_eq!(samples[240], 16384);
        assert_eq!(samples[400], -8192);
        assert!(samples[560..3200].iter().all(|&s| s == 0));
        assert_eq!(samples[3200], 24576);
    }

    #[test]
    fn xrun_slow_recognizer_does_not_drop_master_audio_or_create_empty_success() {
        let data: Vec<_> = (0..512)
            .map(|i| Packet::Audio(i * 10, vec![0.5; 160], 0))
            .collect();
        let (samples, anchors, pressure) = run_archive(data, 1);
        assert_eq!(samples, vec![16384; 512 * 160]);
        assert_eq!(anchors, [(0, true)]);
        assert!(!pressure.dropped.load(Ordering::Acquire));
        assert!(pressure.behind.load(Ordering::Acquire));
        assert!(run_archive(vec![Packet::End(500)], 1).0.is_empty());
    }

    #[test]
    fn active_capture_blocks_lock_until_stopped() {
        let state = CaptureState::default();
        let (control, _commands) = mpsc::channel();
        *state.0.lock().unwrap() = Some(Session {
            control,
            stop: Arc::new(AtomicBool::new(false)),
            owner: None,
        });
        assert!(state.ensure_idle().is_err());
        drop(state.0.lock().unwrap().take());
        state.ensure_idle().unwrap();
    }

    #[test]
    fn independent_tracks_share_seek_time_without_overwriting_audio() {
        for rate in [44100, 48000] {
            let mut track = vec![42; rate as usize / 10];
            pad_to(&mut track, 99, rate);
            assert_eq!(track_ms(track.len(), rate), 100);
            pad_to(&mut track, 1237, rate);
            assert_eq!(track_ms(track.len(), rate), 1237);
            assert_eq!(track[rate as usize / 10 - 1], 42);
            assert_eq!(track[rate as usize / 10], 0);
        }
    }

    /// EV-6：双音源设备探测（真机）。默认忽略，需在有真实设备的机器上运行。
    /// 本环境若默认输出设备自带输入（MacBook 扬声器），按设计拒绝并提示切换设备——
    /// 这不是失败，而是 PRD §02.1「无法确认系统回采音源」的诚实降级。
    #[test]
    #[ignore = "requires real system-audio capture device; run manually on target Mac"]
    fn dual_source_device_probe() {
        let host = cpal::default_host();
        let output = host.default_output_device().expect("没有默认输出设备");
        let _input = host.default_input_device().expect("没有默认输入设备");
        let output_supports_input = output.supports_input();
        println!("output supports_input={output_supports_input}; input present=true");
        if cfg!(target_os = "macos") && output_supports_input {
            println!("按设计拒绝：请将系统输出切换到纯输出设备（如 BlackHole 之外的外放）");
        }
    }
}

// A user-initiated signal test. Reuse the capture callback, discard samples in RAM.
fn signal_status(count: usize, peak: f32) -> &'static str {
    if count == 0 {
        "empty"
    } else if peak < 0.003 {
        "quiet"
    } else if peak >= 0.999 {
        "clip"
    } else {
        "ok"
    }
}
fn measure(system: bool) -> Result<&'static str, String> {
    let host = cpal::default_host();
    let (device, cfg) = if system {
        let d = host.default_output_device().ok_or("missing")?;
        #[cfg(target_os = "macos")]
        if d.supports_input() {
            return Err("ambiguous".into());
        }
        let c = d.default_output_config().map_err(|_| "device")?;
        (d, c)
    } else {
        let d = host.default_input_device().ok_or("missing")?;
        let c = d.default_input_config().map_err(|_| "device")?;
        (d, c)
    };
    let (tx, rx) = mpsc::sync_channel(8);
    let (err, fail) = mpsc::sync_channel(1);
    let health = Arc::new(Pressure::default());
    let epoch = Arc::new(Mutex::new(Some(Instant::now())));
    let stream = match cfg.sample_format() {
        SampleFormat::F32 => input::<f32>(&device, &cfg, epoch, tx, err, health),
        SampleFormat::I16 => input::<i16>(&device, &cfg, epoch, tx, err, health),
        SampleFormat::I32 => input::<i32>(&device, &cfg, epoch, tx, err, health),
        _ => return Err("format".into()),
    }
    .map_err(|_| "device")?;
    stream.play().map_err(|_| "device")?;
    let (mut count, mut peak) = (0, 0f32);
    let start = Instant::now();
    while start.elapsed() < Duration::from_millis(1800) {
        if fail.try_recv().is_ok() {
            return Err("device".into());
        }
        if let Ok(Packet::Audio(_, pcm, _)) = rx.recv_timeout(Duration::from_millis(50)) {
            count += pcm.len();
            for v in pcm {
                peak = peak.max(v.abs());
            }
        }
    }
    Ok(signal_status(count, peak))
}
#[tauri::command]
pub async fn probe_audio(
    app: tauri::AppHandle,
    microphone: bool,
    system_audio: bool,
) -> Result<Vec<(String, String)>, String> {
    static PROBING: AtomicBool = AtomicBool::new(false);
    if PROBING.swap(true, Ordering::AcqRel) {
        return Err("音源检测中".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        struct Release;
        impl Drop for Release {
            fn drop(&mut self) {
                PROBING.store(false, Ordering::Release)
            }
        }
        let _release = Release;
        app.state::<CaptureState>().ensure_idle()?;
        let mut rows = vec![];
        for (enabled, system, name) in [(microphone, false, "mic"), (system_audio, true, "system")]
        {
            if enabled {
                rows.push((
                    name.to_string(),
                    measure(system).map(str::to_owned).unwrap_or_else(|e| e),
                ));
            }
        }
        Ok(rows)
    })
    .await
    .map_err(|_| "检测异常")?
}
#[test]
fn distinguishes_silence_dropout_and_clipping() {
    assert_eq!(signal_status(0, 0.), "empty");
    assert_eq!(signal_status(2048, 0.0001), "quiet");
    assert_eq!(signal_status(2048, 0.4), "ok");
    assert_eq!(signal_status(2048, 1.), "clip");
}
