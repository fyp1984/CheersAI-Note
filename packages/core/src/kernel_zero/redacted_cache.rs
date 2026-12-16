//! A marker is an authenticated, encrypted result, never a user-editable flag.
use super::*;

#[derive(Serialize, Deserialize)]
struct Artifact {
    created: u64,
    masked: String,
    mapping: Vec<Mapping>,
}
const TTL: u64 = 24 * 3600;

fn policy(dir: &Path) -> Result<String, PrivacyError> {
    match fs::read_to_string(dir.join("redaction-policy-id")) {
        Ok(value) if !value.trim().is_empty() => Ok(value),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        _ => Err(PrivacyError::Storage),
    }
}

impl OutboundGate<'_> {
    pub(super) fn prepare_redacted(
        &self,
        text: &str,
        audit: &mut AuditEntry<'_>,
    ) -> Result<(RedactedText, Vec<Mapping>, String), PrivacyError> {
        let provider = self.provider.ok_or(PrivacyError::Vault)?;
        let revision = policy(self.directory)?;
        // Legacy servers do a fresh redaction on every request. No offline reuse.
        let version = provider.dictionary_version()?;
        let scope = format!(
            "note-redaction-v2|{}|{}|{}|{}",
            version.as_deref().unwrap_or("legacy"),
            provider.cache_scope(),
            revision,
            audit.source_hash
        );
        let folder = self.directory.join("redacted");
        let path = folder.join(format!(
            "{:x}.redacted.cn01",
            Sha256::digest(scope.as_bytes())
        ));
        if let (Some(_), Ok(bytes)) = (&version, self.crypto.read(&path, scope.as_bytes())) {
            if let Ok(item) = serde_json::from_slice::<Artifact>(&bytes) {
                if audit
                    .timestamp
                    .checked_sub(item.created)
                    .is_some_and(|age| age < TTL)
                    && !item.masked.trim().is_empty()
                {
                    audit.cache_hit = true;
                    return Ok((RedactedText(item.masked), item.mapping, revision));
                }
            }
        }
        let (masked, mapping) = provider.redact(text, version.as_deref())?;
        let item = Artifact {
            created: audit.timestamp,
            masked: masked.0,
            mapping,
        };
        let data = serde_json::to_vec(&item).map_err(|_| PrivacyError::Storage)?;
        self.crypto.save(&path, scope.as_bytes(), &data)?;
        // Only generated artifacts inside the private cache are eligible for cleanup.
        if let Ok(entries) = fs::read_dir(folder) {
            for file in entries.flatten() {
                if file
                    .file_name()
                    .to_string_lossy()
                    .ends_with(".redacted.cn01")
                    && file
                        .metadata()
                        .and_then(|m| m.modified())
                        .ok()
                        .and_then(|t| t.elapsed().ok())
                        .is_some_and(|a| a.as_secs() >= TTL)
                {
                    let _ = fs::remove_file(file.path());
                }
            }
        }
        Ok((RedactedText(item.masked), item.mapping, revision))
    }
    pub(super) fn check_revision(&self, revision: &str) -> Result<(), PrivacyError> {
        if policy(self.directory)? != revision {
            return Err(PrivacyError::Vault);
        }
        Ok(())
    }
}
