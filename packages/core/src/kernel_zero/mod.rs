//! Only this module may construct and transmit a model request.
mod crypto;
pub use crypto::CryptoVault;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tempfile::NamedTempFile;
use url::Url;
use uuid::Uuid;

#[derive(Debug, thiserror::Error)]
pub enum PrivacyError {
    #[error("Vault 未配置或不可用")]
    Vault,
    #[error("本地加密校验失败")]
    Crypto,
    #[error("本地存储不可用")]
    Storage,
    #[error("模型配置无效或请求失败")]
    Model,
}
impl From<std::io::Error> for PrivacyError {
    fn from(_: std::io::Error) -> Self {
        Self::Storage
    }
}

const PROTOCOL: &str = "cheersai-vault-note-v1";
fn client() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .try_proxy_from_env(false)
        .redirects(0)
        .timeout(Duration::from_secs(15))
        .build()
}
fn decode<T: serde::de::DeserializeOwned>(response: ureq::Response) -> Option<T> {
    if response.status() != 200 {
        return None;
    }
    let mut data = Vec::new();
    response
        .into_reader()
        .take(4_194_305)
        .read_to_end(&mut data)
        .ok()?;
    if data.len() > 4_194_304 {
        return None;
    }
    serde_json::from_slice(&data).ok()
}

pub struct RedactionProvider {
    port: u16,
    agent: ureq::Agent,
}
impl RedactionProvider {
    pub fn loopback(port: u16) -> Self {
        Self {
            port,
            agent: client(),
        }
    }
    fn endpoint(&self) -> String {
        format!("http://127.0.0.1:{}/api/v1/note/redaction", self.port)
    }
    pub fn health(&self) -> Result<(), PrivacyError> {
        #[derive(Deserialize)]
        struct Probe {
            protocol: String,
        }
        let probe: Probe = self
            .agent
            .get(&self.endpoint())
            .call()
            .ok()
            .and_then(decode)
            .ok_or(PrivacyError::Vault)?;
        if probe.protocol != PROTOCOL {
            return Err(PrivacyError::Vault);
        }
        Ok(())
    }
    fn redact(&self, text: &str) -> Result<(RedactedText, Vec<Mapping>), PrivacyError> {
        self.health()?;
        #[derive(Deserialize)]
        struct Reply {
            protocol: String,
            redacted: bool,
            text: String,
            mapping: Vec<Mapping>,
        }
        let reply: Reply = self
            .agent
            .post(&self.endpoint())
            .send_json(serde_json::json!({"text":text}))
            .ok()
            .and_then(decode)
            .ok_or(PrivacyError::Vault)?;
        if reply.protocol != PROTOCOL || !reply.redacted || reply.text.trim().is_empty() {
            return Err(PrivacyError::Vault);
        }
        Ok((RedactedText(reply.text), reply.mapping))
    }
}
#[derive(Deserialize, Serialize)]
struct Mapping {
    original: String,
    masked: String,
    rule_id: String,
}
#[derive(Serialize)]
#[serde(transparent)]
struct RedactedText(String);

struct Verified;
impl Serialize for Verified {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_bool(true)
    }
}
#[derive(Serialize)]
struct LlmRequest<'a> {
    model: &'a str,
    redacted: Verified,
    messages: [Message<'a>; 1],
}
#[derive(Serialize)]
struct Message<'a> {
    role: &'static str,
    content: &'a RedactedText,
}
impl<'a> LlmRequest<'a> {
    fn new(model: &'a str, text: &'a RedactedText) -> Self {
        Self {
            model,
            redacted: Verified,
            messages: [Message {
                role: "user",
                content: text,
            }],
        }
    }
}
#[derive(Clone, Copy, Serialize)]
pub enum Caller {
    Summary,
    Checklist,
    Copilot,
}
pub struct OutboundGate<'a> {
    pub provider: Option<&'a RedactionProvider>,
    pub crypto: &'a CryptoVault,
    pub directory: &'a Path,
}
#[derive(Serialize)]
struct AuditEntry<'a> {
    timestamp: u64,
    caller: Caller,
    redacted: bool,
    model: &'a str,
    token_count: Option<u64>,
    source_hash: String,
    status: &'static str,
}
impl OutboundGate<'_> {
    /// Model names and endpoints come from settings. The prompt includes all instructions and context.
    pub fn send(
        &self,
        caller: Caller,
        text: &str,
        model: &str,
        endpoint: &Url,
        api_key: Option<&str>,
    ) -> Result<String, PrivacyError> {
        let dir = self.directory.join("audit");
        fs::create_dir_all(&dir)?;
        let mut audit = AuditEntry {
            timestamp: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| PrivacyError::Storage)?
                .as_secs(),
            caller,
            redacted: false,
            model,
            token_count: None,
            source_hash: format!("{:x}", Sha256::digest(text.as_bytes())),
            status: "started",
        };
        let request_id = Uuid::new_v4().to_string();
        let id = request_id.as_str();
        let path = dir.join(format!("{id}.json"));
        let record = |entry: &AuditEntry| -> Result<(), PrivacyError> {
            let mut tmp = NamedTempFile::new_in(&dir)?;
            serde_json::to_writer(&mut tmp, entry).map_err(|_| PrivacyError::Storage)?;
            tmp.flush()?;
            tmp.as_file().sync_all()?;
            tmp.persist(&path).map_err(|_| PrivacyError::Storage)?;
            Ok(())
        };
        record(&audit)?;
        let result = (|| {
            if endpoint.scheme() != "https"
                && !(endpoint.scheme() == "http" && endpoint.host_str() == Some("127.0.0.1"))
            {
                return Err(PrivacyError::Model);
            }
            let (masked, mapping) = self.provider.ok_or(PrivacyError::Vault)?.redact(text)?;
            let map = serde_json::to_vec(&mapping).map_err(|_| PrivacyError::Storage)?;
            self.crypto.save(
                &self.directory.join("mapping").join(id),
                id.as_bytes(),
                &map,
            )?;
            audit.redacted = true;
            audit.status = "dispatching";
            record(&audit)?;
            let agent = client();
            let mut req = agent.post(endpoint.as_str());
            if let Some(key) = api_key {
                req = req.set("Authorization", &format!("Bearer {key}"));
            }
            #[derive(Deserialize)]
            struct Completion {
                choices: Vec<Choice>,
                usage: Option<Usage>,
            }
            #[derive(Deserialize)]
            struct Usage {
                total_tokens: u64,
            }
            #[derive(Deserialize)]
            struct Choice {
                message: Content,
            }
            #[derive(Deserialize)]
            struct Content {
                content: String,
            }
            let wire = serde_json::to_value(LlmRequest::new(model, &masked))
                .map_err(|_| PrivacyError::Model)?;
            let response: Completion = req
                .send_json(wire)
                .ok()
                .and_then(decode)
                .ok_or(PrivacyError::Model)?;
            audit.token_count = response.usage.map(|u| u.total_tokens);
            response
                .choices
                .into_iter()
                .next()
                .map(|c| c.message.content)
                .ok_or(PrivacyError::Model)
        })();
        audit.status = match &result {
            Ok(_) => "completed",
            Err(PrivacyError::Vault) => "vault_blocked",
            Err(PrivacyError::Model) => "model_failed",
            Err(_) => "storage_failed",
        };
        record(&audit)?;
        result
    }
    pub fn export_audit(&self, mut out: impl Write) -> Result<(), PrivacyError> {
        let dir = self.directory.join("audit");
        if !dir.exists() {
            return Ok(());
        }
        for entry in fs::read_dir(dir)? {
            let path = entry?.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            let v: serde_json::Value =
                serde_json::from_reader(File::open(path)?).map_err(|_| PrivacyError::Storage)?;
            serde_json::to_writer(&mut out, &v).map_err(|_| PrivacyError::Storage)?;
            out.write_all(b"\n")?;
        }
        Ok(())
    }
}
