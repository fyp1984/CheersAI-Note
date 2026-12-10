use crate::{
    audio_pipeline::{EchoReference, MicrophoneFilter},
    live_doc::TranscribedBlock,
    types::{AlignmentLevel, SourceLabel, TimeAnchor},
};
use sherpa_onnx::{
    LinearResampler, OnlineRecognizer, OnlineRecognizerConfig, OnlineStream, SileroVadModelConfig,
    VadModelConfig, VoiceActivityDetector,
};
use std::{collections::VecDeque, path::Path};

const RATE: usize = 16000;
const WINDOW: usize = 512;

pub struct SpeechLane {
    speaker: SourceLabel,
    recognizer: OnlineRecognizer,
    vad: VoiceActivityDetector,
    stream: Option<OnlineStream>,
    resampler: Option<LinearResampler>,
    pending: Vec<f32>,
    capture_frames: Vec<f32>,
    capture_samples: u64,
    reference: Option<EchoReference>,
    filter: Option<MicrophoneFilter>,
    preroll: VecDeque<f32>,
    samples: u64,
    start: u64,
    last_text: String,
}

impl SpeechLane {
    pub fn open(root: &Path, speaker: SourceLabel, rate: u32) -> Result<Self, String> {
        let model = |name: &str| {
            let path = root.join(name);
            if !path.is_file() {
                return Err(format!("缺少已校验的模型文件 {name}"));
            }
            Ok(Some(path.to_str().ok_or("模型路径编码无效")?.to_owned()))
        };
        let mut cfg = OnlineRecognizerConfig::default();
        let transducer = &mut cfg.model_config.transducer;
        transducer.encoder = model("zipformer/encoder-epoch-99-avg-1.int8.onnx")?;
        transducer.decoder = model("zipformer/decoder-epoch-99-avg-1.int8.onnx")?;
        transducer.joiner = model("zipformer/joiner-epoch-99-avg-1.int8.onnx")?;
        cfg.model_config.tokens = model("zipformer/tokens.txt")?;
        cfg.model_config.num_threads = 2;
        let recognizer = OnlineRecognizer::create(&cfg).ok_or("无法加载中文语音模型")?;
        let cfg = VadModelConfig {
            silero_vad: SileroVadModelConfig {
                model: model("silero_vad.onnx")?,
                window_size: WINDOW as i32,
                threshold: 0.5,
                min_speech_duration: 0.15,
                min_silence_duration: 0.45,
                max_speech_duration: 25.0,
            },
            sample_rate: RATE as i32,
            num_threads: 1,
            ..Default::default()
        };
        let vad = VoiceActivityDetector::create(&cfg, 32.0).ok_or("无法加载 VAD")?;
        let resampler = if rate == RATE as u32 {
            None
        } else {
            Some(LinearResampler::create(rate as i32, RATE as i32).ok_or("不支持设备采样率")?)
        };
        Ok(Self {
            speaker,
            recognizer,
            vad,
            resampler,
            stream: None,
            pending: Vec::new(),
            capture_frames: Vec::new(),
            capture_samples: 0,
            reference: None,
            filter: None,
            preroll: VecDeque::new(),
            samples: 0,
            start: 0,
            last_text: String::new(),
        })
    }

    pub fn attach_reference(&mut self, reference: EchoReference) {
        match self.speaker {
            SourceLabel::Me => self.filter = Some(MicrophoneFilter::new(reference)),
            SourceLabel::Them => self.reference = Some(reference),
        }
    }

    fn prepare(&mut self, audio: &[f32], offset: u64, flush: bool) {
        let buffer = &mut self.capture_frames;
        if let Some(r) = &self.resampler {
            buffer.extend(r.resample(audio, flush));
        } else {
            buffer.extend_from_slice(audio);
        }
        if flush {
            buffer.resize(buffer.len().next_multiple_of(160), 0.);
        }
        let mut frames = buffer.chunks_exact(160);
        for data in frames.by_ref() {
            let frame: &[f32; 160] = data.try_into().expect("exact 10 ms frame");
            let at = offset + self.capture_samples / 16;
            if let Some(reference) = &self.reference {
                reference.push(at, *frame);
            }
            let processed = self.filter.as_mut().map(|f| f.apply(at, frame));
            // Standardize each independent source to 16-bit PCM before VAD/ASR.
            self.pending.extend(
                processed
                    .as_ref()
                    .unwrap_or(frame)
                    .iter()
                    .map(|x| ((x * 32768.).round().clamp(-32768., 32767.) as i16) as f32 / 32768.),
            );
            self.capture_samples += 160;
        }
        let consumed = buffer.len() - frames.remainder().len();
        buffer.drain(..consumed);
    }

    pub fn feed(&mut self, audio: &[f32], offset: u64, emit: &mut impl FnMut(TranscribedBlock)) {
        self.prepare(audio, offset, false);
        self.process(offset, emit);
    }

    pub fn finish(&mut self, offset_ms: u64, emit: &mut impl FnMut(TranscribedBlock)) {
        self.prepare(&[], offset_ms, true);
        if !self.pending.len().is_multiple_of(WINDOW) {
            self.pending
                .resize(self.pending.len().next_multiple_of(WINDOW), 0.0);
        }
        self.process(offset_ms, emit);
        self.vad.flush();
        self.finalize(offset_ms, emit);
    }

    /// Start a new device-clock epoch after a discontinuity.
    pub fn reset(&mut self) {
        self.stream = None;
        self.vad.reset();
        if let Some(r) = &self.resampler {
            r.reset();
        }
        self.pending.clear();
        self.capture_frames.clear();
        self.preroll.clear();
        self.last_text.clear();
        self.samples = 0;
        self.start = 0;
        self.capture_samples = 0;
    }

    fn process(&mut self, offset: u64, emit: &mut impl FnMut(TranscribedBlock)) {
        let data = std::mem::take(&mut self.pending);
        let mut frames = data.chunks_exact(WINDOW);
        for frame in frames.by_ref() {
            self.samples += WINDOW as u64;
            self.vad.accept_waveform(frame);
            if let Some(s) = &self.stream {
                s.accept_waveform(RATE as i32, frame);
            } else {
                self.preroll.extend(frame);
                while self.preroll.len() > RATE / 2 {
                    self.preroll.drain(..WINDOW.min(self.preroll.len()));
                }
                if self.vad.detected() {
                    self.start = self.samples - self.preroll.len() as u64;
                    let s = self.recognizer.create_stream();
                    s.accept_waveform(RATE as i32, self.preroll.make_contiguous());
                    self.preroll.clear();
                    self.stream = Some(s);
                }
            }
            if !self.vad.is_empty() {
                self.finalize(offset, emit);
            } else if let Some(s) = &self.stream {
                if self.recognizer.is_ready(s) {
                    let text = self.decode(s);
                    if !text.is_empty() && text != self.last_text {
                        emit(self.block(offset, self.start, self.samples, text.clone(), false));
                        self.last_text = text;
                    }
                }
            }
        }
        self.pending.extend_from_slice(frames.remainder());
    }

    fn decode(&self, s: &OnlineStream) -> String {
        while self.recognizer.is_ready(s) {
            self.recognizer.decode(s);
        }
        self.recognizer
            .get_result(s)
            .map(|r| r.text.trim().to_string())
            .unwrap_or_default()
    }

    fn finalize(&mut self, offset: u64, emit: &mut impl FnMut(TranscribedBlock)) {
        while let Some(segment) = self.vad.front() {
            let s = self.stream.take().unwrap_or_else(|| {
                let s = self.recognizer.create_stream();
                s.accept_waveform(RATE as i32, segment.samples());
                s
            });
            s.accept_waveform(RATE as i32, &[0.0; RATE / 2]);
            s.input_finished();
            let text = self.decode(&s);
            let start = segment.start() as u64;
            if !text.is_empty() {
                let mut block = self.block(
                    offset,
                    start,
                    start + segment.samples().len() as u64,
                    text,
                    true,
                );
                block.pcm = segment
                    .samples()
                    .iter()
                    .map(|v| (v * 32768.0).round() as i16)
                    .collect();
                emit(block);
            }
            self.vad.pop();
            self.preroll.clear();
            self.last_text.clear();
        }
    }

    fn block(
        &self,
        offset: u64,
        start: u64,
        end: u64,
        text: String,
        finalized: bool,
    ) -> TranscribedBlock {
        TranscribedBlock {
            speaker: self.speaker,
            anchor: TimeAnchor::new(offset + start / 16, offset + end / 16),
            text,
            alignment_level: AlignmentLevel::Segment,
            confidence: None,
            finalized,
            pcm: Vec::new(),
        }
    }
}
