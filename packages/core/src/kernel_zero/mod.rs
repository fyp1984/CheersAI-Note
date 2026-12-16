//! Only this module may construct and transmit a model request.
mod crypto;
mod redacted_cache;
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
    address: std::net::SocketAddrV4,
    agent: ureq::Agent,
}
impl RedactionProvider {
    pub fn loopback(port: u16) -> Self {
        Self {
            address: std::net::SocketAddrV4::new(std::net::Ipv4Addr::LOCALHOST, port),
            agent: client(),
        }
    }
    pub fn at(address: std::net::SocketAddrV4) -> Result<Self, PrivacyError> {
        let ip = address.ip();
        if address.port() == 0 || (*ip != std::net::Ipv4Addr::LOCALHOST && !ip.is_private()) {
            return Err(PrivacyError::Vault);
        }
        Ok(Self {
            address,
            agent: client(),
        })
    }
    pub fn cache_scope(&self) -> String {
        let scheme = if self.address.ip().is_loopback() {
            "http"
        } else {
            "https"
        };
        format!("{scheme}://{}", self.address)
    }
    fn endpoint(&self) -> String {
        format!("{}/api/v1/note/redaction", self.cache_scope())
    }
    pub fn health(&self) -> Result<(), PrivacyError> {
        self.dictionary_version().map(|_| ())
    }
    pub fn dictionary_version(&self) -> Result<Option<String>, PrivacyError> {
        #[derive(Deserialize)]
        struct Probe {
            dictionary_version: Option<String>,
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
        Ok(probe
            .dictionary_version
            .filter(|s| s.len() == 64 && s.bytes().all(|v| v.is_ascii_hexdigit())))
    }
    fn redact(
        &self,
        text: &str,
        version: Option<&str>,
    ) -> Result<(RedactedText, Vec<Mapping>), PrivacyError> {
        #[derive(Deserialize)]
        struct Reply {
            dictionary_version: Option<String>,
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
        if version.is_some() && version != reply.dictionary_version.as_deref() {
            return Err(PrivacyError::Vault);
        }
        if reply.protocol != PROTOCOL || !reply.redacted || reply.text.trim().is_empty() {
            return Err(PrivacyError::Vault);
        }
        // Refuse a contradictory success response rather than leaking known originals.
        if reply
            .mapping
            .iter()
            .any(|m| !m.original.is_empty() && reply.text.contains(&m.original))
        {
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

#[derive(Serialize)]
struct LlmRequest<'a> {
    model: &'a str,
    messages: [Message<'a>; 1],
}
#[derive(Serialize)]
struct Message<'a> {
    role: &'static str,
    content: &'a RedactedText,
}
// Ollama can constrain the response on the server. Keep external APIs
// unchanged: some OpenAI-compatible servers do not implement JSON schema.
fn structured_output(caller: Caller, grounded: bool) -> serde_json::Value {
    use serde_json::json;
    let chinese = json!({"type":"string","minLength":1,"maxLength":160});
    let question = json!({"type":"string","pattern":"^[^?？。！；]{8,64}？$"});
    let (keys, fields) = match caller {
        Caller::Notes => (
            ["title", "lines"],
            json!({"title":chinese,"lines":{"type":"array","items":{"type":"integer","minimum":1},"minItems":1}}),
        ),
        Caller::Checklist => (
            ["kind", "quote"],
            json!({"kind":{"type":"string","enum":["决定","行动项","待定"]},"quote":{"type":"string"}}),
        ),
        Caller::Copilot if grounded => (
            ["ref_id", "question"],
            json!({"ref_id":{"type":"string"},"question":question}),
        ),
        Caller::Copilot => (
            ["quote", "question"],
            json!({"quote":chinese,"question":question}),
        ),
        Caller::Summary => {
            return json!({"type":"object","properties":{"summary":{"type":"string","description":"中文摘要，保留原文中数字的写法","minLength":1}},"required":["summary"],"additionalProperties":false})
        }
    };
    json!({"type":"array","items":{"type":"object","properties":fields,"required":keys,"additionalProperties":false}})
}

impl<'a> LlmRequest<'a> {
    fn new(model: &'a str, text: &'a RedactedText) -> Self {
        Self {
            model,
            messages: [Message {
                role: "user",
                content: text,
            }],
        }
    }
}
#[derive(Clone, Copy, Serialize)]
pub enum Caller {
    Notes,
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
    prompt_tokens: Option<u64>,
    completion_tokens: Option<u64>,
    elapsed_ms: Option<u64>,
    skill: Option<&'a str>,
    provider: Option<&'a str>,
    request_id: &'a str,
    cache_hit: bool,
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
        self.send_tagged(
            caller,
            text,
            model,
            endpoint,
            api_key,
            None,
            None,
            false,
            Uuid::new_v4(),
        )
    }
    #[allow(clippy::too_many_arguments)]
    pub fn send_tagged(
        &self,
        caller: Caller,
        text: &str,
        model: &str,
        endpoint: &Url,
        api_key: Option<&str>,
        skill: Option<&str>,
        provider: Option<&str>,
        grounded: bool,
        request: Uuid,
    ) -> Result<String, PrivacyError> {
        let started = std::time::Instant::now();
        let dir = self.directory.join("audit");
        fs::create_dir_all(&dir)?;
        let request_id = request.to_string();
        let mut audit = AuditEntry {
            timestamp: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| PrivacyError::Storage)?
                .as_secs(),
            caller,
            redacted: false,
            model,
            token_count: None,
            request_id: &request_id,
            skill,
            provider,
            elapsed_ms: None,
            prompt_tokens: None,
            completion_tokens: None,
            cache_hit: false,
            source_hash: format!("{:x}", Sha256::digest(text.as_bytes())),
            status: "started",
        };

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
            let lan = crate::model::pinned_ollama(self.directory, endpoint);
            if !(crate::model::allowed_endpoint(endpoint) || (lan && api_key.is_none())) {
                return Err(PrivacyError::Model);
            }
            let (masked, mapping, revision) = self.prepare_redacted(text, &mut audit)?;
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
            let mut req = agent
                .post(endpoint.as_str())
                .timeout(Duration::from_secs(120));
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
                total_tokens: Option<u64>,
                prompt_tokens: Option<u64>,
                completion_tokens: Option<u64>,
            }
            #[derive(Deserialize)]
            struct Choice {
                message: Content,
            }
            #[derive(Deserialize)]
            struct Content {
                content: String,
            }
            let mut wire = serde_json::to_value(LlmRequest::new(model, &masked))
                .map_err(|_| PrivacyError::Model)?;
            let ollama =
                lan || (endpoint.host_str() == Some("127.0.0.1") && endpoint.port() == Some(11434));
            if ollama && skill.is_some() {
                wire["response_format"] = serde_json::json!({"type":"json_schema","json_schema":{"name":"note_result","strict":true,"schema":structured_output(caller,grounded)}});
            }
            if ollama {
                wire["temperature"] = serde_json::json!(0.0);
                wire["max_tokens"] = serde_json::json!(1600);
            }
            self.check_revision(&revision)?;
            let response: Completion = req
                .send_json(wire)
                .ok()
                .and_then(decode)
                .ok_or(PrivacyError::Model)?;
            if let Some(u) = response.usage {
                audit.prompt_tokens = u.prompt_tokens;
                audit.completion_tokens = u.completion_tokens;
                audit.token_count = u
                    .total_tokens
                    .or_else(|| u.prompt_tokens?.checked_add(u.completion_tokens?));
            }
            response
                .choices
                .into_iter()
                .next()
                .map(|c| c.message.content)
                .filter(|s| !s.trim().is_empty())
                .ok_or(PrivacyError::Model)
        })();
        audit.elapsed_ms = Some(started.elapsed().as_millis() as u64);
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
