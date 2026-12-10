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
        atomic::{AtomicBool, Ordering},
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
    Error(String),
    Stopped,
}

#[derive(Default)]
pub struct CaptureState(Mutex<Option<Session>>);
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
    microphone: bool,
    consent: bool,
    events: Channel<CaptureEvent>,
) -> Result<u64, String> {
    if !consent {
        return Err("请先取得参与者录音同意".into());
    }
    #[cfg(feature = "replay-uat")]
    {
        if super::replay_uat::enabled() {
            return super::replay_uat::seed(&app, &events);
        }
    }
    let root = model_dir(&app)?;
    let mut guard = state.0.lock().map_err(|_| "采集状态不可用")?;
    if guard
        .as_ref()
        .is_some_and(|s| s.owner.as_ref().is_some_and(|h| !h.is_finished()))
    {
        return Err("已有采集任务".into());
    }
    guard.take();
    let stop = Arc::new(AtomicBool::new(false));
    let signal = stop.clone();
    let (ready, result) = mpsc::sync_channel(1);
    let audio_dir = crate::notes::audio_target_dir(&app);
    let clips = Arc::new(Clips::new_in(audio_dir)?);
    let archive = clips.clone();
    let (control, commands) = mpsc::channel();
    let owner = thread::spawn(move || {
        let result = run(
            &root, microphone, &signal, &events, &ready, archive, commands,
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
pub async fn stop_capture(state: tauri::State<'_, CaptureState>) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|_| "采集状态不可用")?;
    drop(guard.take());
    Ok(())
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

struct Lane {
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
    Audio(u64, Vec<f32>),
    Pause,
}


fn run(
    root: &Path,
    mic: bool,
    stop: &Arc<AtomicBool>,
    events: &Channel<CaptureEvent>,
    ready: &SyncSender<Result<Instant, String>>,
    clips: Arc<Clips>,
    commands: mpsc::Receiver<PauseRequest>,
) -> Result<(), String> {
    let host = cpal::default_host();
    let output = host
        .default_output_device()
        .ok_or("没有可回采的系统输出设备")?;
    #[cfg(target_os = "macos")]
    if output.supports_input() {
        return Err("当前输出设备同时提供输入，无法确认系统回采音源，请切换输出设备".into());
    }
    let output_config = output.default_output_config().map_err(|e| e.to_string())?;
    let mut devices = vec![(output, output_config, SourceLabel::Them)];
    if mic {
        let input = host.default_input_device().ok_or("没有可用的麦克风")?;
        let config = input.default_input_config().map_err(|e| e.to_string())?;
        devices.push((input, config, SourceLabel::Me));
    }
    let clock = Instant::now();
    let (errors, rx) = mpsc::sync_channel(1);
    let mut lanes = Vec::new();
    // 连续主音轨（第一大内核）：系统音(首个设备)的连续 16k 单声道，供整段回放，
    // 不再靠拼接 VAD 碎段（那是杂音根因）。
    if let Ok(mut m) = crate::replay::MASTER_ID.lock() { *m = None; }
    let master: Arc<std::sync::Mutex<Vec<i16>>> = Arc::new(std::sync::Mutex::new(Vec::new()));
    let primary_rate: Arc<std::sync::Mutex<u32>> = Arc::new(std::sync::Mutex::new(16000));
    let reference = mic.then(cheersai_note_core::audio_pipeline::EchoReference::default);
    let jobs = align::queue(root.to_path_buf(), clips.clone(), events.clone());
    for (device, config, speaker) in devices {
        let rate = config.sample_rate();
        let mut lane = SpeechLane::open(root, speaker, rate)?;
        if let Some(r) = reference.clone() {
            lane.attach_reference(r);
        }
        let (tx, packets) = mpsc::sync_channel::<Packet>(128);
        let boundary = tx.clone();
        let stream = match config.sample_format() {
            SampleFormat::F32 => input::<f32>(&device, &config, clock, tx, errors.clone()),
            SampleFormat::I16 => input::<i16>(&device, &config, clock, tx, errors.clone()),
            SampleFormat::I32 => input::<i32>(&device, &config, clock, tx, errors.clone()),
            _ => return Err("设备 PCM 格式暂不支持".into()),
        }?;
        let channel = events.clone();
        let cancel = stop.clone();
        let clips = clips.clone();
        let jobs = jobs.clone();
        let is_primary = matches!(speaker, SourceLabel::Them);
        let master_ref = master.clone();
        let rate_ref = primary_rate.clone();
        let master_rate_val = rate;
        let mut primary_acc: Vec<i16> = Vec::new();
        let is_primary_final = is_primary;
        let worker = thread::spawn(move || {
            let mut origin = None;
            let mut count = 0u64;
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
            for packet in packets {
                let (at, samples) = match packet {
                    Packet::Audio(at, samples) => (at, samples),
                    Packet::Pause => {
                        lane.finish(origin.take().unwrap_or(0), &mut emit);
                        lane.reset();
                        count = 0;
                        continue;
                    }
                };
                if is_primary_final {
                    // 原采样率 → i16，直接累积，前端按原生率播放（无自写重采样噪声）。
                    primary_acc.extend(samples.iter().map(|x| (x.clamp(-1.0,1.0)*32767.0).round() as i16));
                    if primary_acc.len() >= 1 << 20 {
                        if let Ok(mut guard) = master_ref.lock() { guard.extend_from_slice(&primary_acc); }
                        if let Ok(mut r) = rate_ref.lock() { *r = master_rate_val; }
                        primary_acc.clear();
                    }
                }
                let offset = origin.get_or_insert(at);
                // WASAPI may suspend callbacks during silence. Start a new epoch
                // at the device timestamp so later blocks keep their real offset.
                let expected = *offset + count * 1000 / u64::from(rate);
                if at > expected.saturating_add(100) {
                    lane.finish(*offset, &mut emit);
                    lane.reset();
                    *offset = at;
                    count = 0;
                }
                lane.feed(&samples, *offset, &mut emit);
                count += samples.len() as u64;
            }
            lane.finish(origin.unwrap_or(0), &mut emit);
            if is_primary_final && !primary_acc.is_empty() {
                if let Ok(mut guard) = master_ref.lock() { guard.extend_from_slice(&primary_acc); }
                if let Ok(mut r) = rate_ref.lock() { *r = master_rate_val; }
                primary_acc.clear();
            }
            // 把连续主音轨作为独立片段存入 clips（供 replay_all 使用）。
            if is_primary_final {
                if let Ok(guard) = master_ref.lock() {
                    if !guard.is_empty() {
                        if let Ok(id) = clips.put_master(&guard) {
                            if let Ok(mut m) = crate::replay::MASTER_ID.lock() { *m = Some(id.to_string()); }
                            if let Ok(r) = rate_ref.lock() { crate::replay::MASTER_RATE.store(*r as u64, std::sync::atomic::Ordering::SeqCst); }
                        }
                    }
                }
            }
        });
        lanes.push(Lane {
            packets: Some(boundary),
            stream: Some(stream),
            worker: Some(worker),
        });
    }
    for lane in &lanes {
        lane.stream
            .as_ref()
            .unwrap()
            .play()
            .map_err(|e| e.to_string())?;
    }
    ready.send(Ok(clock)).map_err(|_| "采集已取消")?;
    while !stop.load(Ordering::Acquire) {
        if let Ok((paused, reply)) = commands.try_recv() {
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
            let _ = reply.send(result.clone());
            result?;
        }
        if let Ok(err) = rx.recv_timeout(Duration::from_millis(50)) {
            return Err(err);
        }
    }
    // Stop all devices before draining either recognizer.
    for lane in &mut lanes {
        drop(lane.stream.take());
    }
    Ok(())
}

fn input<T: SizedSample + cpal::Sample>(
    device: &Device,
    cfg: &SupportedStreamConfig,
    clock: Instant,
    tx: SyncSender<Packet>,
    error: SyncSender<String>,
) -> Result<Stream, String>
where
    f32: cpal::FromSample<T>,
{
    let count = cfg.channels() as usize;
    let overrun = error.clone();
    device
        .build_input_stream(
            cfg.config(),
            move |data: &[T], info| {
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
                if tx.try_send(Packet::Audio(at, mono)).is_err() {
                    let _ = overrun.try_send("设备队列溢出，采集已中止".into());
                }
            },
            move |e| {
                let _ = error.try_send(e.to_string());
            },
            None,
        )
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// EV-6：双音源设备探测（真机）。默认忽略，需在有真实设备的机器上运行。
    /// 本环境若默认输出设备自带输入（MacBook 扬声器），按设计拒绝并提示切换设备——
    /// 这不是失败，而是 PRD §02.1「无法确认系统回采音源」的诚实降级。
    #[test]
    #[ignore = "requires real system-audio capture device; run manually on target Mac"]
    fn dual_source_device_probe() {
        let host = cpal::default_host();
        let output = host
            .default_output_device()
            .expect("没有默认输出设备");
        let input = host.default_input_device().expect("没有默认输入设备");
        let output_supports_input = output.supports_input();
        println!("output supports_input={output_supports_input}; input present=true");
        if cfg!(target_os = "macos") && output_supports_input {
            println!("按设计拒绝：请将系统输出切换到纯输出设备（如 BlackHole 之外的外放）");
        }
    }
}
