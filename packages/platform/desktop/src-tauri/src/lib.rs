//! CheersAI Note 桌面外壳（Tauri 2）。
//!
//! 只做「平台外壳」该做的事：暴露受 ACL 限制的 IPC 命令，业务逻辑一律在
//! `cheersai-note-core`。**内核零是唯一出域口**——本壳不直接调用任何大模型。

mod agent_skills;
mod agents;
mod ai;
mod align;
mod capture;
mod checklist_skill;
mod components;
mod diarize;
mod dictionary;
mod export;
mod feedback;
mod grounded;
mod ledger;
mod login;
mod notes;
mod notes_meta;
mod privacy;
mod recording_policy;
mod reference_store;
mod references;
mod replay;
#[cfg(feature = "replay-uat")]
mod replay_uat;
mod settings;

#[cfg(target_os = "macos")]
mod updater;
mod workspace;
use cheersai_note_core::capability::{detect, CapabilityProfile};
use tauri::Manager;

/// 返回当前平台的能力档案，供 UI 明示能力等级与降级（三端适配方案 §04.1）。
#[tauri::command]
fn capability_profile() -> CapabilityProfile {
    detect()
}

/// 暴露内核版本与 Slogan，便于 UI 与「关于」页单一来源。
#[tauri::command]
fn kernel_info(app: tauri::AppHandle) -> KernelInfo {
    KernelInfo {
        version: app.package_info().version.to_string(),
        slogan: cheersai_note_core::SLOGAN,
    }
}

#[derive(serde::Serialize)]
struct KernelInfo {
    version: String,
    slogan: &'static str,
}

/// EV-3：窗口对屏幕共享/截图不可见（macOS 用 set_content_protected，
/// Windows 以 skip_taskbar 降低可见性；返回实际采用的方式供 UI 明示）。
#[tauri::command]
fn set_screen_share_invisible(
    window: tauri::WebviewWindow,
    enabled: bool,
) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        window
            .set_content_protected(enabled)
            .map_err(|e| e.to_string())?;
        Ok(if enabled {
            "已启用：窗口不进入屏幕共享与截图"
        } else {
            "已关闭"
        }
        .into())
    }
    #[cfg(not(target_os = "macos"))]
    {
        window
            .set_skip_taskbar(enabled)
            .map_err(|e| e.to_string())?;
        Ok(if enabled {
            "已启用：任务栏隐藏（当前平台不支持完全屏蔽屏幕共享）"
        } else {
            "已关闭"
        }
        .into())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(feature = "replay-uat")]
    if replay_uat::enabled() {
        std::fs::write(replay_uat::root().join("Native QA.md"), "## 原文转写\n").unwrap();
        std::thread::spawn(|| {
            // Network UAT also runs ten sequential model calls. Playback assertions
            // retain their independent per-click 300 ms threshold.
            let deadline = if std::env::var_os("NOTE_TEST_PROFILE").is_some() {
                240
            } else {
                60
            };
            std::thread::sleep(std::time::Duration::from_secs(deadline));
            eprintln!("Native UAT exceeded its overall deadline.");
            std::process::exit(1);
        });
    }
    let builder = tauri::Builder::default().plugin(tauri_plugin_dialog::init());
    #[cfg(target_os = "macos")]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updater::Updates::default());
    #[cfg(feature = "replay-uat")]
    let builder = builder
        .manage(capture::UatChannel::default())
        .on_page_load(|webview, payload| replay_uat::install(webview, payload.event()));
    builder
        .setup(|app| {
            #[cfg(target_os = "windows")]
            if let (Some(window), Some(icon)) =
                (app.get_webview_window("main"), app.default_window_icon())
            {
                window.set_icon(icon.clone())?;
            }
            privacy::initialize_recording(app.handle());
            let state = components::init(app.handle())?;
            app.manage(state);
            Ok(())
        })
        .manage(login::Auth::default())
        .manage(privacy::PrivacyState::default())
        .manage(replay::ReplayState::default())
        .manage(capture::CaptureState::default())
        .manage(workspace::WorkspaceState::default())
        .invoke_handler(tauri::generate_handler![
            capability_profile,
            kernel_info,
            #[cfg(target_os = "macos")]
            updater::update_check,
            #[cfg(target_os = "macos")]
            updater::update_download,
            #[cfg(target_os = "macos")]
            updater::update_install,
            #[cfg(target_os = "macos")]
            updater::update_restart,
            set_screen_share_invisible,
            components::component_list,
            components::component_probe_url,
            components::component_verify,
            components::component_install,
            components::component_set_local_root,
            components::component_local_root,
            settings::obsidian_open,
            settings::theme_load,
            settings::theme_save,
            settings::config_load,
            settings::config_save,
            settings::model_install_capability,
            settings::model_route,
            settings::model_key_set,
            settings::model_test,
            settings::list_fonts,
            dictionary::vault_add_sensitive_term,
            feedback::submit_feedback,
            dictionary::local_terms,
            dictionary::remove_term,
            dictionary::vault_terms,
            dictionary::push_terms,
            dictionary::resource_link,
            ledger::ai_ledger,
            agent_skills::agent_skills,
            settings::sensitivity_request,
            settings::knowledge_scan,
            settings::knowledge_source_kinds,
            settings::question_list_add_model,
            settings::question_list_add_manual,
            notes::vault_path,
            notes::check_storage,
            notes::vault_set,
            notes::note_tree,
            notes::note_new,
            notes::note_open,
            notes::note_open_tab,
            notes::note_copy_path,
            notes::note_open_obsidian,
            notes::note_save,
            notes::note_delete,
            notes::note_rename,
            notes::note_mkdir,
            notes::note_props,
            notes::note_prune,
            notes::audio_dir_get,
            notes::locale_get,
            notes::locale_set,
            notes::audio_dir_set,
            notes::note_move,
            notes::note_duplicate,
            notes::note_reveal,
            notes::note_open_default,
            notes::model_list,
            notes::draft_save,
            notes::draft_take,
            notes::draft_clear,
            notes::draft_clear_all,
            export::export_html,
            export::export_word,
            export::export_pdf,
            login::login_state,
            login::login_start,
            login::login_cancel,
            login::login_logout,
            login::login_profile,
            login::login_update,
            references::reference_preview,
            reference_store::reference_config,
            ai::ai_generate_questions,
            ai::ai_generate_checklist,
            ai::ai_generate_summary,
            ai::ai_generate_notes,
            ai::ai_precheck,
            ai::lan_profile,
            ai::lan_models,
            privacy::privacy_status,
            privacy::configure_vault,
            privacy::start_local_vault,
            privacy::set_storage_lock,
            privacy::recording_security_status,
            privacy::recording_security_set,
            privacy::export_audit,
            #[cfg(feature = "replay-uat")]
            replay_uat::finish_replay_uat,
            #[cfg(feature = "replay-uat")]
            replay_uat::uat_seed_clip,
            #[cfg(feature = "replay-uat")]
            replay_uat::uat_clock,
            #[cfg(feature = "replay-uat")]
            replay_uat::uat_report,
            replay::replay_save,
            diarize::diarize,
            replay::replay_load,
            replay::replay_update,
            replay::replay_audio,
            replay::replay_pcm,
            replay::replay_all,
            replay::replay_master_rate,
            replay::replay_export_wav,
            capture::start_capture,
            capture::probe_audio,
            capture::pause_capture,
            capture::stop_capture,
            workspace::record_block,
            workspace::content_config,
            workspace::summary_state,
            workspace::summary_refresh,
            workspace::copilot_questions,
            workspace::session_create,
            workspace::session_list,
            workspace::session_open,
            workspace::export_markdown
        ])
        .run(tauri::generate_context!())
        .expect("error while running CheersAI Note");
}
