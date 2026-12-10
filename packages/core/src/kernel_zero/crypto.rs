use super::PrivacyError;
use aes_gcm::{
    aead::{Aead, AeadCore, KeyInit, OsRng, Payload},
    Aes256Gcm, Nonce,
};
use std::{fs, io::Write, path::Path};
use tempfile::NamedTempFile;
use zeroize::Zeroizing;

/// The platform retrieves this 256-bit key only after an explicit unlock.
pub struct CryptoVault(Zeroizing<[u8; 32]>);

impl CryptoVault {
    /// 复制密钥句柄（仍由 Zeroizing 包裹，离开作用域即清零）。
    pub fn clone_key(&self) -> Zeroizing<[u8; 32]> {
        self.0.clone()
    }

    pub fn generate_key() -> Zeroizing<[u8; 32]> {
        Zeroizing::new(Aes256Gcm::generate_key(OsRng).into())
    }

    pub fn unlock(key: Zeroizing<[u8; 32]>) -> Self {
        Self(key)
    }

    pub fn save(&self, path: &Path, context: &[u8], data: &[u8]) -> Result<(), PrivacyError> {
        let cipher =
            Aes256Gcm::new_from_slice(self.0.as_slice()).map_err(|_| PrivacyError::Crypto)?;
        let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
        let ciphertext = cipher
            .encrypt(
                &nonce,
                Payload {
                    msg: data,
                    aad: context,
                },
            )
            .map_err(|_| PrivacyError::Crypto)?;
        let dir = path.parent().ok_or(PrivacyError::Storage)?;
        fs::create_dir_all(dir)?;
        let mut file = NamedTempFile::new_in(dir)?;
        file.write_all(b"CN01")?;
        file.write_all(&nonce)?;
        file.write_all(&ciphertext)?;
        file.as_file().sync_all()?;
        file.persist(path).map_err(|_| PrivacyError::Storage)?;
        Ok(())
    }

    pub fn read(&self, path: &Path, context: &[u8]) -> Result<Zeroizing<Vec<u8>>, PrivacyError> {
        let bytes = fs::read(path)?;
        if !bytes.starts_with(b"CN01") || bytes.len() < 32 {
            return Err(PrivacyError::Crypto);
        }
        let cipher =
            Aes256Gcm::new_from_slice(self.0.as_slice()).map_err(|_| PrivacyError::Crypto)?;
        cipher
            .decrypt(
                Nonce::from_slice(&bytes[4..16]),
                Payload {
                    msg: &bytes[16..],
                    aad: context,
                },
            )
            .map(Zeroizing::new)
            .map_err(|_| PrivacyError::Crypto)
    }
}
