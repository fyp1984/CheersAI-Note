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
        json!({"model":"test","redacted":true,"messages":[{"role":"user","content":content}]})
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
