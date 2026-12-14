use super::{capture::CaptureEvent, replay::Clips};
use cheersai_note_core::{
    alignment::{on_timeline, Word},
    types::TimeAnchor,
};
use std::{
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{
        mpsc::{self, SyncSender},
        Arc,
    },
    thread,
};
use tauri::ipc::Channel;
use uuid::Uuid;
pub struct Job {
    pub id: Uuid,
    pub text: String,
    pub anchor: TimeAnchor,
}
struct Worker {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}
impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl Worker {
    fn start(root: &Path) -> Result<Self, ()> {
        let python = root.parent().ok_or(())?.join(if cfg!(windows) {
            "alignment-runtime/python.exe"
        } else {
            "alignment-runtime/bin/python3.11"
        });
        let mut child = Command::new(python)
            .arg("-I")
            .arg("-B")
            .arg("-c")
            .arg(include_str!("../../../../../scripts/align_worker.py"))
            .arg(root.join("alignment-zh"))
            .env("HF_HUB_OFFLINE", "1")
            .env("TRANSFORMERS_OFFLINE", "1")
            .env("HF_HUB_DISABLE_TELEMETRY", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| ())?;
        let input = child.stdin.take().unwrap();
        let output = BufReader::new(child.stdout.take().unwrap());
        Ok(Self {
            child,
            input,
            output,
        })
    }
    fn align(&mut self, job: &Job, pcm: &[u8]) -> Result<Vec<Word>, ()> {
        writeln!(
            self.input,
            "{}",
            serde_json::json!({"text":job.text,"size":pcm.len()})
        )
        .map_err(|_| ())?;
        self.input
            .write_all(pcm)
            .and_then(|()| self.input.flush())
            .map_err(|_| ())?;
        let mut line = String::new();
        self.output.read_line(&mut line).map_err(|_| ())?;
        serde_json::from_str(&line).map_err(|_| ())
    }
}
pub fn queue(
    root: PathBuf,
    clips: Arc<Clips>,
    events: Channel<CaptureEvent>,
) -> (SyncSender<Job>, mpsc::Receiver<()>) {
    let (tx, rx) = mpsc::sync_channel::<Job>(16);
    let (done, finished) = mpsc::channel();
    thread::spawn(move || {
        let mut worker = None;
        for job in rx {
            let words = (|| {
                if worker.is_none() {
                    worker = Some(Worker::start(&root)?);
                }
                let pcm = clips.read(job.id).map_err(|_| ())?;
                let words = worker.as_mut().unwrap().align(&job, &pcm)?;
                Ok::<_, ()>(on_timeline(&job.text, job.anchor, words))
            })();
            match words {
                Ok(Some(words)) => {
                    if events
                        .send(CaptureEvent::Aligned {
                            id: job.id.to_string(),
                            words,
                        })
                        .is_err()
                    {
                        break;
                    }
                }
                Ok(None) => {}
                Err(()) => {
                    let _ = events.send(CaptureEvent::Error(
                        "本机词级对齐不可用，当前会话保留段级回听".into(),
                    ));
                    break;
                }
            }
        }
        let _ = done.send(());
    });
    (tx, finished)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires the local WhisperX runtime and verified alignment model"]
    fn real_worker_preserves_session_clock_and_accepts_multiple_clips() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../..");
        let reference: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../../tests/fixtures/alignment-zh.json"
        ))
        .unwrap();
        let wav = include_bytes!("../../../../../tests/fixtures/alignment-zh.wav");
        assert_eq!(&wav[36..40], b"data");
        let pcm = &wav[44..];
        let mut worker = Worker::start(&root.join("models")).unwrap();
        for offset in [1234, 45_000] {
            let job = Job {
                id: Uuid::new_v4(),
                text: reference["text"].as_str().unwrap().into(),
                anchor: TimeAnchor::new(offset, offset + pcm.len() as u64 / 32),
            };
            let words = worker.align(&job, pcm).unwrap();
            let words = on_timeline(&job.text, job.anchor, words).unwrap();
            assert_eq!(words.len(), reference["words"].as_array().unwrap().len());
            for (actual, expected) in words.iter().zip(reference["words"].as_array().unwrap()) {
                assert_eq!(actual.text, expected["text"].as_str().unwrap());
                assert!(
                    actual
                        .start_ms
                        .abs_diff(offset + expected["start_ms"].as_u64().unwrap())
                        <= 200
                );
                assert!(
                    actual
                        .end_ms
                        .abs_diff(offset + expected["end_ms"].as_u64().unwrap())
                        <= 200
                );
            }
        }
    }
}
