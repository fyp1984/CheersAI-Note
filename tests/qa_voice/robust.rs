use cheersai_note_core::{audio_pipeline, components, live_doc, types};
#[path = "../../packages/core/src/asr/streaming.rs"]
mod streaming;
fn main() {
    let rate: u32 = std::env::args().nth(1).unwrap().parse().unwrap();
    let mut lane =
        streaming::SpeechLane::open("models".as_ref(), types::SourceLabel::Them, rate).unwrap();
    let mut input = std::io::stdin().lock();
    use std::io::Read;
    loop {
        let mut size = [0; 4];
        if input.read_exact(&mut size).is_err() {
            break;
        }
        let mut buf = vec![0; u32::from_le_bytes(size) as usize];
        input.read_exact(&mut buf).unwrap();
        let data: Vec<_> = buf
            .chunks_exact(4)
            .map(|v| f32::from_le_bytes(v.try_into().unwrap()))
            .collect();
        let mut out = String::new();
        let mut emit = |b: live_doc::TranscribedBlock| {
            if b.finalized {
                if rate == 16000 {
                    let start = (b.anchor.start_ms - 1370) as usize * 16;
                    assert!(!b.pcm.is_empty());
                    assert!(
                        (start..start + 16).any(|i| data.get(i..i + b.pcm.len()).is_some_and(
                            |samples| samples
                                .iter()
                                .zip(&b.pcm)
                                .all(|(x, y)| (x * 32768.).round() as i16 == *y)
                        ))
                    );
                }
                out.push_str(&b.text)
            }
        };
        for part in data.chunks(rate as usize / 50) {
            lane.feed(part, 1370, &mut emit)
        }
        lane.finish(1370, &mut emit);
        println!("{}", out);
        lane.reset();
    }
}
