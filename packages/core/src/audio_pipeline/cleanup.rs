use sonora::{
    config::{AdaptiveDigital, EchoCanceller, GainController2, NoiseSuppression},
    AudioProcessing, Config, StreamConfig,
};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};

const FRAME: usize = 160;
type RenderHistory = VecDeque<(u64, [f32; FRAME])>;

/// Short history of independently captured system sound, used only as the AEC reference.
#[derive(Default, Clone)]
pub struct EchoReference(Arc<Mutex<RenderHistory>>);
impl EchoReference {
    pub fn push(&self, at: u64, frame: [f32; FRAME]) {
        let mut history = self.0.lock().unwrap();
        if history.len() == 100 {
            history.pop_front();
        }
        history.push_back((at, frame));
    }
    fn at(&self, at: u64) -> [f32; FRAME] {
        self.0
            .lock()
            .unwrap()
            .iter()
            .rev()
            .find(|(t, _)| *t <= at && at - *t < 10)
            .map(|(_, v)| *v)
            .unwrap_or([0.0; FRAME])
    }
}

/// Speech enhancement acts only on the microphone. The system signal used by AEC
/// never enters its ASR input. All processing here uses 10 ms frames at 16 kHz.
pub struct MicrophoneFilter {
    reference: EchoReference,
    aec_ns: AudioProcessing,
    agc: AudioProcessing,
    delay: [f32; 512],
    pos: usize,
    coefficient: f32,
    previous_input: f32,
    previous_output: f32,
}
impl MicrophoneFilter {
    pub fn new(reference: EchoReference) -> Self {
        let format = StreamConfig::new(16000, 1);
        let processor = |cfg| {
            AudioProcessing::builder()
                .config(cfg)
                .capture_config(format)
                .render_config(format)
                .build()
        };
        Self {
            reference,
            aec_ns: processor(Config {
                echo_canceller: Some(EchoCanceller::default()),
                noise_suppression: Some(NoiseSuppression::default()),
                ..Default::default()
            }),
            agc: processor(Config {
                gain_controller2: Some(GainController2 {
                    adaptive_digital: Some(AdaptiveDigital {
                        initial_gain_db: 0.,
                        max_gain_db: 12.,
                        ..Default::default()
                    }),
                    ..Default::default()
                }),
                ..Default::default()
            }),
            delay: [0.; 512],
            pos: 0,
            coefficient: 0.,
            previous_input: 0.,
            previous_output: 0.,
        }
    }

    pub fn apply(&mut self, at: u64, input: &[f32; FRAME]) -> [f32; FRAME] {
        let reference = self.reference.at(at);
        let mut cleaned = [0.0; FRAME];
        self.aec_ns
            .process_render_f32(&[&reference], &mut [&mut cleaned])
            .expect("fixed mono render frame");
        self.aec_ns
            .process_capture_f32(&[input], &mut [&mut cleaned])
            .expect("fixed mono input frame");
        // Delayed linear prediction suppresses correlated late reflections.
        // Limit subtraction to keep direct speech when room acoustics change.
        for x in &mut cleaned {
            let past = self.delay[self.pos];
            self.delay[self.pos] = *x;
            self.pos = (self.pos + 1) % self.delay.len();
            let direct = *x - self.coefficient * past;
            self.coefficient = (0.9999 * self.coefficient
                + 0.001 * direct * past / (0.01 + past * past))
                .clamp(-0.3, 0.3);
            // 80 Hz high-pass EQ before gain control.
            let filtered = 0.9695 * (self.previous_output + direct - self.previous_input);
            self.previous_input = direct;
            self.previous_output = filtered;
            *x = filtered;
        }
        let mut out = [0.; FRAME];
        self.agc
            .process_capture_f32(&[&cleaned], &mut [&mut out])
            .expect("fixed mono AGC frame");
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_system_frame_does_not_replay_previous_audio() {
        let reference = EchoReference::default();
        let repeated = std::array::from_fn(|i| (i as f32 * 0.12).sin() * 0.2);
        reference.push(3, repeated);
        reference.push(23, repeated);
        // The microphone starts 4 ms later. Preserve the actual repetition.
        assert_eq!(reference.at(7), repeated);
        assert_eq!(reference.at(17), [0.; FRAME]);
        assert_eq!(reference.at(27), repeated);
    }

    #[test]
    fn repeated_render_audio_does_not_enter_silent_mic() {
        let reference = EchoReference::default();
        let mut mic = MicrophoneFilter::new(reference.clone());
        let tone: [f32; FRAME] = std::array::from_fn(|i| (i as f32 * 0.12).sin() * 0.2);
        let mut projection = 0.;
        let mut energy = 0.;
        for at in (0..500).step_by(10) {
            reference.push(at, tone);
            let output = mic.apply(at, &[0.; FRAME]);
            for (sample, render) in output.into_iter().zip(tone) {
                projection += sample * render;
                energy += render * render;
            }
        }
        // AEC can add comfort noise. Measure coherent leakage of the render tone.
        assert!(projection.abs() < energy * 0.001);
    }
}
