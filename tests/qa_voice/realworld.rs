use cheersai_note_core::{audio_pipeline, components, live_doc, types};
#[path = "../../packages/core/src/asr/streaming.rs"]
mod streaming;
use std::io::{self, Read};
fn main() {
    let mut lane = streaming::SpeechLane::open_with_language(
        "models".as_ref(),
        types::SourceLabel::Them,
        16000,
        std::env::var("NOTE_SPEECH").as_deref() == Ok("zh"),
    )
    .unwrap();
    assert!(lane.has_sentence_model());
    let mut input = io::stdin().lock();
    let mut count = 0;
    loop {
        let mut size = [0; 4];
        if input.read_exact(&mut size).is_err() {
            break;
        }
        let mut raw = vec![0u8; u32::from_le_bytes(size) as usize];
        input.read_exact(&mut raw).unwrap();
        let data: Vec<f32> = raw
            .chunks_exact(4)
            .map(|v| f32::from_le_bytes(v.try_into().unwrap()))
            .collect();
        let base = 1370 + count * 791;
        let mut blocks = Vec::new();
        let mut interim = None;
        let mut emit = |b: live_doc::TranscribedBlock| {
            if b.finalized {
                blocks.push(b)
            } else if interim.is_none() {
                interim = Some(b.anchor.end_ms)
            }
        };
        for frame in data.chunks(320) {
            lane.feed(frame, base, &mut emit);
        }
        lane.finish(base, &mut emit);
        print!("{}", interim.unwrap_or(base) - base);
        for b in blocks {
            let start = b.anchor.start_ms.checked_sub(base).unwrap();
            let end = b.anchor.end_ms.checked_sub(base).unwrap();
            let i = start as usize * 16;
            let same = !b.pcm.is_empty()
                && (i..i + 16).any(|x| {
                    data.get(x..x + b.pcm.len()).is_some_and(|slice| {
                        slice
                            .iter()
                            .zip(&b.pcm)
                            .all(|(v, w)| (*v * 32768.).round() as i16 == *w)
                    })
                });
            let valid = same
                && end > start
                && end * 16 <= data.len() as u64
                && (end - start).abs_diff(b.pcm.len() as u64 / 16) <= 1;
            print!(
                "\t{start} {end} {} {}",
                valid as u8,
                b.text.replace(['\n', '\t', '\r'], " ")
            );
        }
        println!();
        lane.reset();
        count += 1;
    }
}
