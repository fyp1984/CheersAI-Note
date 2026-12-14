use cheersai_note_core::{asr::SpeechLane, types::SourceLabel};
fn main() {
    let rate: u32 = std::env::args().nth(1).unwrap().parse().unwrap();
    let bytes = std::fs::read("tests/qa_voice/master.pcm").unwrap();
    std::fs::write("tests/qa_voice/export.wav",pcm_i16_to_wav(&bytes,rate,1)).unwrap();
    let samples: Vec<_> = bytes.chunks_exact(2)
        .map(|p| i16::from_le_bytes([p[0],p[1]]) as f32 / 32768.).collect();
    let mut lane = SpeechLane::open("models".as_ref(), SourceLabel::Them, rate).unwrap();
    let mut blocks = Vec::new();
    for part in samples.chunks(rate as usize/50) {
        lane.feed(part,1370,&mut |b| blocks.push(b));
    }
    lane.finish(1370,&mut |b| blocks.push(b));
    assert!(blocks.iter().any(|b| !b.finalized));
    for b in blocks.into_iter().filter(|b| b.finalized) {
        println!("{} {} {}", b.anchor.start_ms,b.anchor.end_ms,b.text);
    }
}
