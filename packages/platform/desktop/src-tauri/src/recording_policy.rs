//! Opt-in managed installations only. Freeze the entitlement at recording start.
use serde::Deserialize;
use std::{collections::HashMap, io::Read, time::Duration};
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Policy {
    enabled: bool,
    guest_seconds: u64,
    member_seconds: u64,
    tiers: HashMap<String, u64>,
    #[serde(default)]
    tier: String,
}
impl Policy {
    fn interval(&self, signed_in: bool) -> Option<Duration> {
        if !self.enabled {
            return None;
        }
        let seconds = if signed_in {
            self.tiers
                .get(&self.tier)
                .copied()
                .unwrap_or(self.member_seconds)
        } else {
            self.guest_seconds
        };
        (seconds > 0).then(|| Duration::from_secs(seconds))
    }
}
fn load(url: &str) -> Option<Policy> {
    let r = ureq::AgentBuilder::new()
        .redirects(0)
        .try_proxy_from_env(false)
        .timeout(Duration::from_millis(900))
        .build()
        .get(url)
        .call()
        .ok()?;
    serde_json::from_reader(r.into_reader().take(32768)).ok()
}
pub fn interval(app: &tauri::AppHandle) -> Option<Duration> {
    let endpoint = match std::env::var("NOTE_OPERATIONS_URL").ok().as_deref() {
        Some("local") => "http://127.0.0.1:47862/api/policy",
        _ => option_env!("NOTE_OPERATIONS_URL")
            .filter(|u| u.starts_with("https://") && u.ends_with("/api/policy"))?,
    };
    let p = load(endpoint)?;
    if !p.enabled {
        return None;
    }
    match crate::login::policy_identity(app).ok()? {
        None => p.interval(false),
        Some(id) => load(&format!("{endpoint}?user={id}"))?.interval(true),
    }
}
#[derive(Default)]
pub struct Window {
    start: Duration,
}
impl Window {
    pub fn due(&self, elapsed: Duration, limit: Option<Duration>) -> bool {
        limit.is_some_and(|t| elapsed.saturating_sub(self.start) >= t)
    }
    pub fn resume(&mut self, elapsed: Duration) {
        self.start = elapsed;
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn membership_and_pause_boundaries() {
        let mut p:Policy=serde_json::from_str(r#"{"enabled":false,"guestSeconds":360,"memberSeconds":0,"tier":"student","tiers":{"student":720}}"#).unwrap();
        assert_eq!(p.interval(false), None);
        p.enabled = true;
        assert_eq!(p.interval(true), Some(Duration::from_secs(720)));
        p.tier.clear();
        assert_eq!(p.interval(true), None);
        let mut w = Window::default();
        for i in 1..=10 {
            let end = Duration::from_secs(i * 360);
            assert!(!w.due(end - Duration::from_millis(1), p.interval(false)));
            assert!(w.due(end, p.interval(false)));
            assert!(!w.due(end, p.interval(true)));
            w.resume(end);
        }
    }
}
