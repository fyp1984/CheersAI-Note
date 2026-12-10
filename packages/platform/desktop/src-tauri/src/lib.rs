//! CheersAI Note 桌面外壳（Tauri 2）。
//!
//! 只做「平台外壳」该做的事：暴露受 ACL 限制的 IPC 命令，业务逻辑一律在
//! `cheersai-note-core`。**内核零是唯一出域口**——本壳不直接调用任何大模型。

mod align;
mod capture;
mod components;
mod privacy;
mod replay;
mod settings;
mod skills;
mod notes;
mod notes_meta;
mod login;
mod export;
mod ai;
#[cfg(feature = "replay-uat")]
mod replay_uat;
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
fn kernel_info() -> KernelInfo {
    KernelInfo {
        version: cheersai_note_core::VERSION,
        slogan: cheersai_note_core::SLOGAN,
    }
}

#[derive(serde::Serialize)]
struct KernelInfo {
    version: &'static str,
    slogan: &'static str,
}

/// EV-3：窗口对屏幕共享/截图不可见（macOS 用 set_content_protected，
/// Windows 以 skip_taskbar 降低可见性；返回实际采用的方式供 UI 明示）。
#[tauri::command]
fn set_screen_share_invisible(window: tauri::WebviewWindow, enabled: bool) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        window
            .set_content_protected(enabled)
            .map_err(|e| e.to_string())?;
        return Ok(if enabled {
            "已启用：窗口不进入屏幕共享与截图"
        } else {
            "已关闭"
        }
        .into());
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
        std::thread::spawn(|| {
            std::thread::sleep(std::time::Duration::from_secs(60));
            eprintln!("Native replay UAT timed out before all ten playback measurements.");
            std::process::exit(1);
        });
    }
    let builder = tauri::Builder::default().plugin(tauri_plugin_dialog::init());
    #[cfg(feature = "replay-uat")]
    let builder =
        builder.on_page_load(|webview, payload| replay_uat::install(webview, payload.event()));
    builder
        .setup(|app| {
            let state = components::init(app.handle())?;
            app.manage(state);
            Ok(())
        })
        .manage(privacy::PrivacyState::default())
        .manage(replay::ReplayState::default())
        .manage(capture::CaptureState::default())
        .manage(workspace::WorkspaceState::default())
        .invoke_handler(tauri::generate_handler![
            capability_profile,
            kernel_info,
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
            settings::model_key_has,
            settings::model_test,
            settings::list_fonts,
            settings::vault_add_sensitive_term,
            skills::skill_list,
            skills::skill_read,
            skills::skill_save,
            skills::skill_import,
            settings::sensitivity_request,
            settings::knowledge_scan,
            settings::knowledge_source_kinds,
            settings::question_list_add_model,
            settings::question_list_add_manual,
            notes::vault_path,
            notes::vault_set,
            notes::note_tree,
            notes::note_new,
            notes::note_open,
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
            login::login_server_get,
            login::login_server_set,
            login::login_state,
            login::login_wechat_qr,
            login::login_wechat_poll,
            login::login_logout,
            ai::ai_generate_questions,
            ai::ai_generate_checklist,
            ai::ai_generate_summary,
            ai::ai_precheck,
            privacy::privacy_status,
            privacy::configure_vault,
            privacy::set_storage_lock,
            privacy::export_audit,
            #[cfg(feature = "replay-uat")]
            replay_uat::finish_replay_uat,
            #[cfg(feature = "replay-uat")]
            replay_uat::uat_seed_clip,
            replay::replay_pcm,
            replay::replay_all,
            replay::replay_master_rate,
            replay::replay_export_wav,
            capture::start_capture,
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
