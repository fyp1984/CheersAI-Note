//! Native-only updater. A webview never supplies a download URL, key or binary.
use semver::Version;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

type Result<T> = std::result::Result<T, &'static str>;
#[derive(Default)]
pub(crate) struct Updates {
    candidate: Mutex<Option<Update>>,
    package: Mutex<Option<Vec<u8>>>,
    installed: AtomicBool,
    active: AtomicBool,
}
#[derive(serde::Serialize)]
pub(crate) struct Status {
    version: Option<String>,
    ready: bool,
    installed: bool,
}
struct Guard<'a>(&'a AtomicBool);
impl Drop for Guard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}
impl Updates {
    fn enter(&self) -> Result<Guard<'_>> {
        if self.active.swap(true, Ordering::AcqRel) {
            return Err("busy");
        }
        Ok(Guard(&self.active))
    }
    fn status(&self) -> Result<Status> {
        Ok(Status {
            version: self
                .candidate
                .lock()
                .map_err(|_| "busy")?
                .as_ref()
                .map(|u| u.version.clone()),
            ready: self.package.lock().map_err(|_| "busy")?.is_some(),
            installed: self.installed.load(Ordering::Acquire),
        })
    }
}

fn newer(current: &Version, next: &Version) -> bool {
    next.pre.is_empty() && next.build.is_empty() && next.cmp_precedence(current).is_gt()
}
fn trusted(url: &url::Url, version: &str) -> bool {
    let arch = std::env::consts::ARCH;
    let expected=format!("https://github.com/fyp1984/CheersAI-Note/releases/download/v{version}/CheersAI-Note-{version}-darwin-{arch}.app.tar.gz");
    url.as_str() == expected
}
fn failure(e: Error) -> &'static str {
    match e {
        Error::MissingSignedVersion
        | Error::SignedVersionMismatch { .. }
        | Error::Minisign(_)
        | Error::Base64(_) => "verify",
        Error::TargetNotFound(_) | Error::TargetsNotFound(_) | Error::ReleaseNotFound => {
            "unpublished"
        }
        Error::Reqwest(_) | Error::Network(_) => "network",
        _ => "install",
    }
}
fn safe(app: &AppHandle) -> Result<()> {
    app.state::<crate::capture::CaptureState>()
        .ensure_idle()
        .map_err(|_| "busy")?;
    app.state::<crate::replay::ReplayState>()
        .ensure_saved()
        .map_err(|_| "busy")
}

#[tauri::command]
pub(crate) async fn update_check(app: AppHandle) -> Result<Status> {
    // No network from a development process, fixture runner or unsigned web preview.
    if cfg!(debug_assertions) || cfg!(feature = "replay-uat") {
        return Err("unsupported");
    }
    let state = app.state::<Updates>();
    let _guard = state.enter()?;
    if state.installed.load(Ordering::Acquire) {
        return state.status();
    }
    let updater = app
        .updater_builder()
        .version_comparator(|current, release| newer(&current, &release.version))
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(failure)?;
    let mut next = updater.check().await.map_err(failure)?;
    if let Some(update) = next.as_mut() {
        if !trusted(&update.download_url, &update.version) || update.signature.is_empty() {
            return Err("verify");
        }
        update.timeout = Some(Duration::from_secs(180));
    }
    *state.candidate.lock().map_err(|_| "busy")? = next;
    *state.package.lock().map_err(|_| "busy")? = None;
    state.status()
}

#[tauri::command]
pub(crate) async fn update_download(app: AppHandle, version: String) -> Result<Status> {
    let state = app.state::<Updates>();
    let _guard = state.enter()?;
    if state.installed.load(Ordering::Acquire) {
        return state.status();
    }
    let update = state
        .candidate
        .lock()
        .map_err(|_| "busy")?
        .clone()
        .ok_or("mismatch")?;
    if update.version != version {
        return Err("mismatch");
    }
    // The plugin verifies both the archive bytes and the signed version.
    let bytes = update.download(|_, _| {}, || {}).await.map_err(failure)?;
    *state.package.lock().map_err(|_| "busy")? = Some(bytes);
    state.status()
}

#[tauri::command]
pub(crate) async fn update_install(app: AppHandle, version: String) -> Result<Status> {
    let state = app.state::<Updates>();
    let _guard = state.enter()?;
    if state.installed.load(Ordering::Acquire) {
        return state.status();
    }
    safe(&app)?;
    let exe = std::env::current_exe().map_err(|_| "install")?;
    let bundle = exe.ancestors().nth(3).ok_or("install")?;
    if !bundle.ends_with("CheersAI Note.app")
        || bundle.starts_with("/Volumes")
        || bundle
            .components()
            .any(|c| c.as_os_str() == "AppTranslocation")
    {
        return Err("install");
    }
    let update = state
        .candidate
        .lock()
        .map_err(|_| "busy")?
        .clone()
        .ok_or("mismatch")?;
    if update.version != version {
        return Err("mismatch");
    }
    let package = state
        .package
        .lock()
        .map_err(|_| "busy")?
        .take()
        .ok_or("mismatch")?;
    let (result, package) = tauri::async_runtime::spawn_blocking(move || {
        (update.install(&package).map_err(failure), package)
    })
    .await
    .map_err(|_| "install")?;
    if let Err(error) = result {
        *state.package.lock().map_err(|_| "busy")? = Some(package);
        return Err(error);
    }
    state.installed.store(true, Ordering::Release);
    state.status()
}

#[tauri::command]
pub(crate) fn update_restart(app: AppHandle) -> Result<Status> {
    if !app.state::<Updates>().installed.load(Ordering::Acquire) {
        return Err("mismatch");
    }
    safe(&app)?;
    app.request_restart();
    app.state::<Updates>().status()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stable_only_upgrade() {
        let current = Version::parse("1.0.2-rc.8").unwrap();
        for (s, want) in [
            ("1.0.1", false),
            ("1.0.2-rc.9", false),
            ("1.0.2", true),
            ("1.0.3", true),
        ] {
            assert_eq!(newer(&current, &Version::parse(s).unwrap()), want);
        }
        let stable = Version::parse("1.0.2").unwrap();
        assert!(!newer(&stable, &stable));
    }
    #[test]
    fn restrict_release_assets() {
        let good=format!("https://github.com/fyp1984/CheersAI-Note/releases/download/v1.2.0/CheersAI-Note-1.2.0-darwin-{}.app.tar.gz",std::env::consts::ARCH);
        assert!(trusted(&good.parse().unwrap(), "1.2.0"));
        for bad in [
            good.replace("https", "http"),
            good.replace("fyp1984", "other"),
            good.replace("github.com", "github.com.example.org"),
            good.replace(".tar.gz", ".dmg"),
        ] {
            assert!(!trusted(&bad.parse().unwrap(), "1.2.0"));
        }
        assert!(!trusted(&good.parse().unwrap(), "1.2.1"));
    }
    #[test]
    fn single_operation_and_no_stale_restart() {
        let s = Updates::default();
        let guard = s.enter().unwrap();
        assert!(s.enter().is_err());
        drop(guard);
        assert!(s.enter().is_ok());
        let info = s.status().unwrap();
        assert!(!info.installed && !info.ready && info.version.is_none());
    }
}
