use serde::{Deserialize, Serialize};
use std::time::Duration;
use uuid::Uuid;

const ENDPOINT: &str = "https://sso.cheersai.cloud/api/note/feedback";
const UNKNOWN: &str = "feedback_unconfirmed";

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Status {
    Queued,
    Sent,
}

#[derive(Serialize, Deserialize, Debug)]
pub(crate) struct Receipt {
    status: Status,
    id: String,
}

fn validate(message: &str, id: &str) -> Result<(), &'static str> {
    if message.trim().is_empty()
        || message.chars().count() > 3000
        || !Uuid::parse_str(id).is_ok_and(|value| value.to_string() == id)
    {
        return Err("invalid_feedback");
    }
    Ok(())
}

fn receipt(response: ureq::Response, id: &str) -> Result<Receipt, &'static str> {
    if !matches!(response.status(), 200 | 202) {
        return Err(UNKNOWN);
    }
    let result: Receipt = response.into_json().map_err(|_| UNKNOWN)?;
    if result.id != id {
        return Err(UNKNOWN);
    }
    Ok(result)
}

#[tauri::command]
pub(crate) async fn submit_feedback(message: String, id: String) -> Result<Receipt, &'static str> {
    validate(&message, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let response = ureq::AgentBuilder::new()
            .redirects(0)
            .timeout(Duration::from_secs(15))
            .build()
            .post(ENDPOINT)
            .send_json(serde_json::json!({"message": message, "id": id}))
            .map_err(|_| UNKNOWN)?;
        receipt(response, &id)
    })
    .await
    .map_err(|_| UNKNOWN)?
}

#[cfg(test)]
mod tests {
    use super::*;
    const ID: &str = "12345678-1234-4123-8123-123456789abc";

    #[test]
    fn validates_unicode_and_uuid() {
        assert!(validate("字", ID).is_ok());
        assert!(validate(&"🙂".repeat(3000), ID).is_ok());
        assert!(validate(&"🙂".repeat(3001), ID).is_err());
        assert!(validate(" \n", ID).is_err());
        assert!(validate("ok", "invalid").is_err());
    }

    #[test]
    fn requires_matching_receipt() {
        let parse =
            |code, body: &str| receipt(ureq::Response::new(code, "Test", body).unwrap(), ID);
        let queued = format!(r#"{{"status":"queued","id":"{ID}"}}"#);
        let sent = queued.replace("queued", "sent");
        assert_eq!(parse(202, &queued).unwrap().status, Status::Queued);
        assert_eq!(parse(200, &sent).unwrap().status, Status::Sent);
        for code in [201, 307, 400, 500] {
            assert!(parse(code, &sent).is_err());
        }
        for bad in [
            sent.replace(ID, "other"),
            sent.replace("sent", "ok"),
            "invalid".into(),
        ] {
            assert!(parse(200, &bad).is_err());
        }
    }
}
