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
const BUFFER_SECONDS: usize = 32;
const WARMUP: usize = RATE * 200 / 1000;

// A token repeated only in decoder lookahead has no matching recorded sound.
// Preserve repetitions inside speech and all tokens without reliable timing.
fn trim_lookahead(text: &str, tokens: &[String], times: &[f32], end: f32) -> String {
    // Allow 200 ms of emission latency beyond the VAD boundary.
    let end = end + 0.2;
    let Some((last, rest)) = tokens.split_last() else {
        return text.to_owned();
    };
    if times.len() == tokens.len()
        && rest.last() == Some(last)
        && times[times.len() - 1] > end
        && times[times.len() - 2] <= end
        && last.chars().count() == 1
        && text.ends_with(&last.repeat(2))
    {
        return text[..text.len() - last.len()].to_owned();
    }
    text.to_owned()
}

fn sentence_model(root: &Path, mandarin: bool) -> Option<sherpa_onnx::OfflineRecognizer> {
    let dir = root.join("sensevoice");
    let model = dir.join("model.int8.onnx");
    let tokens = dir.join("tokens.txt");
    if crate::components::verify_sha256(
        &tokens,
        "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
    )
    .is_err()
        || crate::components::verify_sha256(
            &model,
            "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
        )
        .is_err()
    {
        return None;
    }
    let mut cfg = sherpa_onnx::OfflineRecognizerConfig::default();
    cfg.model_config.sense_voice = sherpa_onnx::OfflineSenseVoiceModelConfig {
        model: Some(model.to_str()?.to_owned()),
        language: Some(if mandarin { "zh" } else { "auto" }.into()),
        use_itn: false,
    };
    cfg.model_config.tokens = Some(tokens.to_str()?.to_owned());
    cfg.model_config.num_threads = 2;
    sherpa_onnx::OfflineRecognizer::create(&cfg)
}

pub struct SpeechLane {
    sentence: Option<sherpa_onnx::OfflineRecognizer>,
    context_samples: usize,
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
    previous_end: u64,
    original: VecDeque<i16>,
    peak: f32,
    samples: u64,
    start: u64,
    last_text: String,
}

impl SpeechLane {
    pub fn open(root: &Path, speaker: SourceLabel, rate: u32) -> Result<Self, String> {
        Self::open_with_language(root, speaker, rate, false)
    }

    pub fn open_with_language(
        root: &Path,
        speaker: SourceLabel,
        rate: u32,
        mandarin: bool,
    ) -> Result<Self, String> {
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
        let vad =
            VoiceActivityDetector::create(&cfg, BUFFER_SECONDS as f32).ok_or("无法加载 VAD")?;
        let resampler = if rate == RATE as u32 {
            None
        } else {
            Some(LinearResampler::create(rate as i32, RATE as i32).ok_or("不支持设备采样率")?)
        };
        Ok(Self {
            speaker,
            recognizer,
            sentence: sentence_model(root, mandarin),
            context_samples: if mandarin { RATE / 5 } else { RATE / 8 },
            vad,
            resampler,
            stream: None,
            pending: Vec::new(),
            capture_frames: Vec::new(),
            capture_samples: 0,
            reference: None,
            filter: None,
            preroll: VecDeque::new(),
            previous_end: 0,
            original: VecDeque::new(),
            peak: 0.,
            samples: 0,
            start: 0,
            last_text: String::new(),
        })
    }

    pub fn has_sentence_model(&self) -> bool {
        self.sentence.is_some()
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
        let real_samples = self.capture_samples + buffer.len() as u64;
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
        if flush {
            // DSP padding is not recorded audio.
            self.capture_samples = real_samples;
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
        // Let Silero observe an endpoint even when stop cuts through speech.
        // Keep the decoder lookahead out of clips and timeline anchors.
        self.pending.extend_from_slice(&[0.; WINDOW * 16]);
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
        self.original.clear();
        self.previous_end = 0;
        self.peak = 0.;
        self.samples = 0;
        self.start = 0;
        self.capture_samples = 0;
    }

    fn process(&mut self, offset: u64, emit: &mut impl FnMut(TranscribedBlock)) {
        if self.pending.len() < WINDOW {
            return;
        }
        let mut data = std::mem::take(&mut self.pending);
        let mut frames = data.chunks_exact(WINDOW);
        for frame in frames.by_ref() {
            self.samples += WINDOW as u64;
            // Track peaks with immediate attack and a slow release (32 ms frames).
            self.peak = frame.iter().fold(self.peak * 0.98, |p, x| p.max(x.abs()));
            // Fade out the boost for ordinary levels. Limit gain on near-silence.
            let mix = ((0.012 - self.peak) / 0.005).clamp(0., 1.);
            let gain = 1. + mix * (0.12 / self.peak.max(0.0005) - 1.);
            let mut boosted = [0.; WINDOW];
            for (dst, x) in boosted.iter_mut().zip(frame) {
                *dst = x * gain;
            }
            // Keep unamplified PCM for playback for the entire VAD buffer.
            if self.original.len() == RATE * BUFFER_SECONDS {
                self.original.drain(..WINDOW);
            }
            self.original
                .extend(frame.iter().map(|x| (x * 32768.) as i16));
            let frame = &boosted;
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
                    // At recording onset there is no natural left context.
                    if self.start == 0 {
                        s.accept_waveform(RATE as i32, &[0.; WARMUP]);
                    }
                    s.accept_waveform(RATE as i32, self.preroll.make_contiguous());
                    self.preroll.clear();
                    self.stream = Some(s);
                }
            }
            // Silero can wait past max_speech_duration for a pause. Finalize
            // before the PCM ring overwrites the beginning of continuous speech.
            if self.stream.is_some()
                && self.samples - self.start >= (RATE * (BUFFER_SECONDS - 1)) as u64
                && self.vad.is_empty()
            {
                self.vad.flush();
            }
            if !self.vad.is_empty() {
                self.finalize(offset, emit);
            } else if let Some(s) = &self.stream {
                if self.recognizer.is_ready(s) {
                    let text = self.decode(s);
                    if !text.is_empty() && text != self.last_text {
                        emit(self.block(
                            offset,
                            self.start,
                            self.samples.min(self.capture_samples),
                            text.clone(),
                            false,
                        ));
                        self.last_text = text;
                    }
                }
            }
        }
        // Retain the allocation across callbacks and move only the partial frame.
        let consumed = data.len() - frames.remainder().len();
        data.drain(..consumed);
        self.pending = data;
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
            let origin = self.stream.as_ref().map(|_| self.start);
            let s = self.stream.take().unwrap_or_else(|| {
                let s = self.recognizer.create_stream();
                s.accept_waveform(RATE as i32, segment.samples());
                s
            });
            s.accept_waveform(RATE as i32, &[0.0; RATE / 2]);
            s.input_finished();
            let mut text = self.decode(&s);
            let start = segment.start() as u64;
            let len = segment
                .samples()
                .len()
                .min(self.capture_samples.saturating_sub(start) as usize);
            if let (Some(base), Some(result)) = (origin, self.recognizer.get_result(&s)) {
                if let Some(times) = result.timestamps {
                    let warmup = if base == 0 { WARMUP } else { 0 };
                    let end = ((start + len as u64).saturating_sub(base) as usize + warmup) as f32
                        / RATE as f32;
                    text = trim_lookahead(&text, &result.tokens, &times, end);
                }
            }
            // Include real pre-roll in both the decoder input and word-alignment PCM.
            // Never cross the previous finalized sentence or the ring buffer boundary.
            let oldest = self.samples.saturating_sub(self.original.len() as u64);
            let mut clip_start = start.max(oldest);
            let end = start + len as u64;
            if len >= RATE / 4 {
                if let Some(rec) = &self.sentence {
                    let stream = rec.create_stream();
                    let back = start
                        .saturating_sub(oldest.max(self.previous_end))
                        .min(self.context_samples as u64) as usize;
                    clip_start = start.saturating_sub(back as u64).max(oldest);
                    let mut input: Vec<f32> = self
                        .original
                        .iter()
                        .skip((clip_start - oldest) as usize)
                        .take(back)
                        .map(|x| *x as f32 / 32768.)
                        .collect();
                    input.extend_from_slice(&segment.samples()[..len]);
                    stream.accept_waveform(RATE as i32, &input);
                    rec.decode(&stream);
                    if let Some(result) = stream.get_result() {
                        let revised = result.text.trim();
                        // Keep the streaming bilingual spelling of a shared acronym.
                        // Prefer the bilingual decoder if offline ASR spells it as isolated letters.
                        let english = text
                            .split(|c: char| !c.is_ascii_alphabetic())
                            .find(|w| w.len() >= 3);
                        let letters = revised
                            .split_whitespace()
                            .filter(|w| w.len() == 1 && w.is_ascii())
                            .count();
                        let revised = if english.is_some() && letters >= 3 {
                            ""
                        } else {
                            revised
                        };
                        if !revised.is_empty() {
                            let mut output = revised.to_owned();
                            for word in text.split(|c: char| !c.is_ascii_alphabetic()).filter(|w| {
                                w.len() >= 3 && w.chars().all(|c| c.is_ascii_uppercase())
                            }) {
                                output = output
                                    .split_inclusive(char::is_whitespace)
                                    .map(|part| {
                                        if part.trim_end().eq_ignore_ascii_case(word) {
                                            part.to_ascii_uppercase()
                                        } else {
                                            part.to_owned()
                                        }
                                    })
                                    .collect();
                            }
                            text = output;
                        }
                    }
                }
            }
            if !text.is_empty() && len >= 16 && clip_start < end {
                self.previous_end = end;
                let mut block = self.block(offset, clip_start, end, text, true);
                let first = (clip_start - oldest) as usize;
                block.pcm = self
                    .original
                    .iter()
                    .skip(first)
                    .take((end - clip_start) as usize)
                    .copied()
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trim_only_delayed_duplicate_with_timing_evidence() {
        let tokens = ["看".to_string(), "看".to_string()];
        assert_eq!(trim_lookahead("看看", &tokens, &[0.4, 0.8], 1.), "看看");
        assert_eq!(trim_lookahead("看看", &tokens, &[0.8, 1.1], 1.), "看看");
        assert_eq!(trim_lookahead("看看", &tokens, &[], 1.), "看看");
        assert_eq!(trim_lookahead("看看", &tokens, &[1.03, 1.35], 1.), "看");
    }

    #[test]
    #[ignore = "requires local Zipformer and Silero models"]
    fn stop_mid_speech_clips_padding_across_reset() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let wav = sherpa_onnx::Wave::read(
            root.join("tests/fixtures/alignment-zh.wav")
                .to_str()
                .unwrap(),
        )
        .unwrap();
        let mut lane = SpeechLane::open(&root.join("models"), SourceLabel::Them, 16000).unwrap();
        for offset in [0, 5000] {
            let mut blocks = vec![];
            let audio = &wav.samples()[..40003];
            for frame in audio.chunks(317) {
                lane.feed(frame, offset, &mut |b| blocks.push(b));
            }
            lane.finish(offset, &mut |b| blocks.push(b));
            let last = blocks.iter().rfind(|b| b.finalized).unwrap();
            println!("synthetic: {} {:?}", last.text, last.anchor);
            assert!(last.anchor.start_ms >= offset);
            assert!(last.anchor.end_ms <= offset + 2500);
            assert!(last.anchor.end_ms > offset + 2100);
            assert!(
                (last.anchor.end_ms - last.anchor.start_ms).abs_diff(last.pcm.len() as u64 / 16)
                    <= 1
            );
            lane.reset();
        }
    }
}
