use cheersai_note_core::kernel_zero::{Caller, CryptoVault, OutboundGate, RedactionProvider};
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    thread,
};
use url::Url;

fn listener() -> TcpListener {
    TcpListener::bind(("127.0.0.1", 0)).unwrap()
}
fn url(l: &TcpListener) -> Url {
    format!("http://{}/model", l.local_addr().unwrap())
        .parse()
        .unwrap()
}
fn fixture() -> Value {
    serde_json::from_str(include_str!("../../../tests/fixtures/privacy-zh.json")).unwrap()
}
fn request(s: &mut TcpStream) -> Vec<u8> {
    s.set_read_timeout(Some(std::time::Duration::from_secs(3)))
        .unwrap();
    let mut reader = BufReader::new(s);
    let mut len = 0;
    loop {
        let mut line = String::new();
        assert_ne!(reader.read_line(&mut line).unwrap(), 0);
        if line == "\r\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.eq_ignore_ascii_case("content-length") {
                len = v.trim().parse().unwrap();
            }
        }
    }
    let mut data = vec![0; len];
    reader.read_exact(&mut data).unwrap();
    data
}
fn reply(s: &mut TcpStream, value: Value) {
    let data = value.to_string();
    write!(s,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",data.len(),data).unwrap();
}
fn capture_model(l: TcpListener) -> thread::JoinHandle<Value> {
    thread::spawn(move || {
        let (mut s, _) = l.accept().unwrap();
        let body = request(&mut s);
        reply(
            &mut s,
            json!({"choices":[{"message":{"content":"收到"}}],"usage":{"total_tokens":9}}),
        );
        serde_json::from_slice(&body).unwrap()
    })
}
fn exercise(provider: RedactionProvider, expected: Option<&str>) {
    let dir = tempfile::tempdir().unwrap();
    let crypto = CryptoVault::unlock(CryptoVault::generate_key());
    let gate = OutboundGate {
        provider: Some(&provider),
        crypto: &crypto,
        directory: dir.path(),
    };
    let model = listener();
    let endpoint = url(&model);
    let capture = capture_model(model);
    let f = fixture();
    let raw = f["source"].as_str().unwrap();
    let private = f["sensitive"].as_str().unwrap();
    assert_eq!(
        gate.send(Caller::Summary, raw, "test", &endpoint, None)
            .unwrap(),
        "收到"
    );
    let body = capture.join().unwrap();
    let content = body["messages"][0]["content"].as_str().unwrap();
    assert!(!content.contains(private));
    assert!(!content.is_empty());
    if let Some(wanted) = expected {
        assert_eq!(content, wanted);
    }
    assert_eq!(
        body,
        json!({"model":"test","messages":[{"role":"user","content":content}]})
    );
    let mut log = Vec::new();
    gate.export_audit(&mut log).unwrap();
    let entry: Value = serde_json::from_slice(&log).unwrap();
    assert_eq!(entry["status"], "completed");
    assert_eq!(entry["token_count"], 9);
    assert!(!String::from_utf8(log).unwrap().contains(private));
    let path = std::fs::read_dir(dir.path().join("mapping"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let data = std::fs::read(&path).unwrap();
    assert!(!data.windows(private.len()).any(|w| w == private.as_bytes()));
    let aad = path.file_name().unwrap().to_str().unwrap().as_bytes();
    let clear = crypto.read(&path, aad).unwrap();
    assert!(String::from_utf8_lossy(&clear).contains(private));
    assert!(crypto.read(&path, b"another-request").is_err());
    let mut changed = data;
    *changed.last_mut().unwrap() ^= 1;
    std::fs::write(&path, changed).unwrap();
    assert!(crypto.read(&path, aad).is_err());
}
#[test]
fn capture_redacted_request() {
    let vault = listener();
    let port = vault.local_addr().unwrap().port();
    let worker = thread::spawn(move || {
        let (mut s, _) = vault.accept().unwrap();
        request(&mut s);
        reply(&mut s, json!({"protocol":"cheersai-vault-note-v1"}));
        let (mut s, _) = vault.accept().unwrap();
        let received: Value = serde_json::from_slice(&request(&mut s)).unwrap();
        assert_eq!(received, json!({"text":fixture()["source"]}));
        reply(
            &mut s,
            json!({"protocol":"cheersai-vault-note-v1","redacted":true,"text":"会议联络邮箱是 [邮箱]，请记下。","mapping":[{"original":fixture()["sensitive"],"masked":"[邮箱]","rule_id":"email"}]}),
        );
    });
    exercise(
        RedactionProvider::loopback(port),
        Some("会议联络邮箱是 [邮箱]，请记下。"),
    );
    worker.join().unwrap();
}
#[test]
fn missing_or_unhealthy_vault_never_contacts_model() {
    let model = listener();
    model.set_nonblocking(true).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let crypto = CryptoVault::unlock(CryptoVault::generate_key());
    let invalid = listener();
    let port = invalid.local_addr().unwrap().port();
    let worker = thread::spawn(move || {
        let (mut s, _) = invalid.accept().unwrap();
        request(&mut s);
        reply(&mut s, json!({"protocol":"unknown"}));
    });
    let provider = RedactionProvider::loopback(port);
    for vault in [None, Some(&provider)] {
        let gate = OutboundGate {
            provider: vault,
            crypto: &crypto,
            directory: dir.path(),
        };
        assert!(gate
            .send(Caller::Checklist, "虚构原话", "test", &url(&model), None)
            .is_err());
        assert_eq!(
            model.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }
    worker.join().unwrap();
    assert_eq!(
        std::fs::read_dir(dir.path().join("audit")).unwrap().count(),
        2
    );
}
#[test]
#[ignore = "requires a dedicated Vault runtime with the Note route enabled"]
fn capture_actual_vault() {
    let port = std::env::var("NOTE_TEST_VAULT_PORT")
        .unwrap()
        .parse()
        .unwrap();
    exercise(RedactionProvider::loopback(port), None);
}

#[test]
#[ignore = "requires a disposable Vault service"]
fn vault_to_question_contract() {
    use cheersai_note_core::{
        live_doc::TranscribedBlock,
        question::validated_questions,
        types::{AlignmentLevel, SourceLabel, TimeAnchor},
    };
    let dir = tempfile::tempdir().unwrap();
    let crypto = CryptoVault::unlock(CryptoVault::generate_key());
    let port = std::env::var("NOTE_TEST_VAULT_PORT")
        .unwrap()
        .parse()
        .unwrap();
    let vault = RedactionProvider::loopback(port);
    let gate = OutboundGate {
        provider: Some(&vault),
        crypto: &crypto,
        directory: dir.path(),
    };
    let model = listener();
    let endpoint = url(&model);
    let server = thread::spawn(move || {
        let (mut s, _) = model.accept().unwrap();
        let wire: Value = serde_json::from_slice(&request(&mut s)).unwrap();
        let content = wire["messages"][0]["content"].as_str().unwrap();
        assert!(!content.contains("fixture@example.com"));
        assert!(content.contains("周五交付压测报告"));
        assert_eq!(wire.as_object().unwrap().len(), 2);
        let questions = json!([
            {"quote":"周五交付压测报告","question":"谁负责确认压测报告的验收标准？"},
            {"quote":"周五交付压测报告","question":"谁负责确认压测报告的验收标准？"},
            {"quote":"完全没有提到的预算","question":"谁负责确认预算的验收标准？"}
        ]);
        reply(
            &mut s,
            json!({"choices":[{"message":{"content":questions.to_string()}}]}),
        );
    });
    let raw = "周五交付压测报告，联络邮箱 fixture@example.com。";
    let output = gate
        .send(Caller::Copilot, raw, "local-fixture", &endpoint, None)
        .unwrap();
    server.join().unwrap();
    let block = TranscribedBlock {
        speaker: SourceLabel::Them,
        anchor: TimeAnchor::new(100, 1200),
        text: raw.into(),
        finalized: true,
        pcm: Vec::new(),
        confidence: None,
        alignment_level: AlignmentLevel::Segment,
    };
    let accepted = validated_questions(&output, &[block]).unwrap();
    assert_eq!(accepted.lines().count(), 1);
    assert!(accepted.contains("「周五交付压测报告」"));
}

#[cfg(feature = "speech")]
#[test]
#[ignore = "offline ASR, disposable Vault, loopback model and generated test audio"]
fn utterance_to_redacted_question() {
    use cheersai_note_core::{asr::SpeechLane, question::validated_questions, types::SourceLabel};
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let wave =
        sherpa_onnx::Wave::read(root.join("tests/qa_voice/a.wav").to_str().unwrap()).unwrap();
    let mut asr = SpeechLane::open(&root.join("models"), SourceLabel::Them, 16000).unwrap();
    assert!(asr.has_sentence_model());
    let mut blocks = Vec::new();
    for chunk in wave.samples().chunks(320) {
        asr.feed(chunk, 1370, &mut |b| blocks.push(b));
    }
    asr.finish(1370, &mut |b| blocks.push(b));
    blocks.retain(|b| b.finalized);
    assert_eq!(blocks.len(), 1);
    let b = &blocks[0];
    assert!(b.text.contains("讨论项目进度"));
    assert!(b.anchor.start_ms >= 1370);
    let start = (b.anchor.start_ms - 1370) as usize * 16;
    assert!(
        (start..start + 16).any(|i| wave.samples().get(i..i + b.pcm.len()).is_some_and(|x| x
            .iter()
            .zip(&b.pcm)
            .all(|(f, n)| (f * 32768.).round() as i16 == *n)))
    );
    let dir = tempfile::tempdir().unwrap();
    let crypto = CryptoVault::unlock(CryptoVault::generate_key());
    let provider = RedactionProvider::loopback(
        std::env::var("NOTE_TEST_VAULT_PORT")
            .unwrap()
            .parse()
            .unwrap(),
    );
    let gate = OutboundGate {
        provider: Some(&provider),
        crypto: &crypto,
        directory: dir.path(),
    };
    let model = listener();
    let endpoint = url(&model);
    let server = thread::spawn(move || {
        let (mut stream, _) = model.accept().unwrap();
        let body: Value = serde_json::from_slice(&request(&mut stream)).unwrap();
        assert!(!body.to_string().contains("fixture@example.com"));
        assert!(body["messages"][0]["content"]
            .as_str()
            .unwrap()
            .contains("讨论项目进度"));
        reply(
            &mut stream,
            json!({"choices":[{"message":{"content":r#"[{"quote":"讨论项目进度","question":"项目进度以哪些验收指标为准？"}]"#}}]}),
        );
    });
    let text = format!("{}，联络邮箱 fixture@example.com。", b.text);
    let result = gate
        .send(Caller::Copilot, &text, "fixture", &endpoint, None)
        .unwrap();
    server.join().unwrap();
    let list = validated_questions(&result, &blocks).unwrap();
    assert!(list.contains("「讨论项目进度」"));
    println!("{} -> {} @ {}ms", b.text, list, b.anchor.start_ms);
}

#[test]
fn authenticated_marker_reused_only_for_matching_request_and_policy() {
    let dir = tempfile::tempdir().unwrap();
    let crypto = CryptoVault::unlock(CryptoVault::generate_key());
    let vault = listener();
    let provider = RedactionProvider::loopback(vault.local_addr().unwrap().port());
    let worker = thread::spawn(move || {
        for data in [
            json!({"protocol":"cheersai-vault-note-v1","dictionary_version":"a".repeat(64)}),
            json!({"dictionary_version":"a".repeat(64),"protocol":"cheersai-vault-note-v1","redacted":true,"text":"联系 [邮箱]","mapping":[{"original":"fixture@example.com","masked":"[邮箱]","rule_id":"email"}]}),
            json!({"protocol":"cheersai-vault-note-v1","dictionary_version":"a".repeat(64)}),
        ] {
            let (mut stream, _) = vault.accept().unwrap();
            request(&mut stream);
            reply(&mut stream, data);
        }
    });
    let gate = OutboundGate {
        provider: Some(&provider),
        crypto: &crypto,
        directory: dir.path(),
    };
    let raw = "联系 fixture@example.com";
    for n in 1..=2 {
        let model = listener();
        let endpoint = url(&model);
        let capture = capture_model(model);
        gate.send(Caller::Summary, raw, "test", &endpoint, None)
            .unwrap();
        let wire = capture.join().unwrap();
        println!("dispatch {n}: {wire}");
        assert_eq!(wire["messages"][0]["content"], "联系 [邮箱]");
    }
    worker.join().unwrap();
    let mut log = Vec::new();
    gate.export_audit(&mut log).unwrap();
    let audit = String::from_utf8(log).unwrap();
    println!("{audit}");
    assert_eq!(audit.matches(r#""cache_hit":true"#).count(), 1);
    let path = std::fs::read_dir(dir.path().join("redacted"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let bytes = std::fs::read(&path).unwrap();
    assert!(bytes.starts_with(b"CN01"));
    assert!(!String::from_utf8_lossy(&bytes).contains("fixture"));
    let model = listener();
    model.set_nonblocking(true).unwrap();
    let blocked = |input: &str| {
        assert!(gate
            .send(Caller::Summary, input, "test", &url(&model), None)
            .is_err());
        assert_eq!(
            model.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    };
    blocked("联系 fixture@example.com，附新资料");
    std::fs::write(&path, b"redacted=true").unwrap();
    blocked(raw);
    std::fs::write(&path, bytes).unwrap();
    std::fs::write(dir.path().join("redaction-policy-id"), "updated").unwrap();
    blocked(raw);
    println!("Vault offline: changed input, forged marker and changed policy each blocked before dispatch");
}
