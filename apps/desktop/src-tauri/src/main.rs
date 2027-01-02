// Without this, Windows opens a console next to the window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod audio;
mod bundled;
mod commands;
mod diagnosis;
mod dispatch;
mod ime;
mod page;
mod setup;
#[cfg(windows)]
mod toast;
mod update;

use commands::App;
use tandra_core::Store;
use tauri::webview::PageLoadEvent;
use tauri::{Manager, RunEvent};
use update::Updates;

fn main() {
    let data_dir = tandra_core::default_data_dir().ok();
    let synced = bundled::source()
        .zip(data_dir.as_deref())
        .map(|(source, dir)| bundled::sync(&source, &dir.join("bin")).map_err(|e| e.to_string()));
    if let Some(Err(e)) = &synced {
        eprintln!("tandra and tandra-mcp could not be updated: {e}");
    }
    let builder = tauri::Builder::default();
    // On Windows, Tandra shows its messages itself.
    #[cfg(not(windows))]
    let builder = builder.plugin(tauri_plugin_notification::init());
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(
            // The window decides itself what to do with a link.
            tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Updates::new(data_dir.as_deref()))
        .manage(tandra_workspace::Pages::default())
        .manage(diagnosis::Synced(synced))
        .register_asynchronous_uri_scheme_protocol(page::SCHEME, page::answer)
        .manage(App::new(Store::open_default().map(|(store, _)| store)))
        .setup(|app| {
            dispatch::start_heartbeat(app.handle().clone());
            Ok(())
        })
        // A reloaded page has lost its terminals and chats, so nobody could close them.
        .on_page_load(|webview, page| {
            if page.event() == PageLoadEvent::Started {
                webview.state::<App>().close_all();
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::projects,
            commands::general_project,
            commands::input_method,
            commands::tool_schedules,
            commands::chat_open,
            commands::chat_prepare,
            commands::chat_send,
            commands::chat_set,
            commands::chat_act,
            commands::chat_answer,
            commands::chat_interrupt,
            commands::chat_look,
            commands::chat_stop,
            commands::chat_goal,
            commands::chat_steer,
            commands::chat_close,
            commands::open_tasks,
            commands::project_tasks,
            commands::project_conversations,
            commands::search_conversations,
            commands::stop_search,
            commands::delete_conversation,
            commands::recent_activity,
            commands::work,
            commands::agents,
            commands::tokens,
            commands::save_picture,
            commands::subscription_usage,
            commands::account,
            commands::github_account,
            commands::notify,
            commands::audio_output,
            commands::keep_picture,
            commands::add_project,
            commands::create_project,
            commands::rename_project,
            commands::remove_project,
            commands::project_icon,
            commands::set_project_icon,
            commands::design_icons,
            commands::keep_drawing,
            commands::create_task,
            commands::update_task,
            commands::task_history,
            commands::decisions,
            commands::notes,
            commands::save_note,
            commands::delete_note,
            commands::pause_task,
            commands::check_item,
            commands::delete_task,
            commands::project_files,
            commands::project_old_picture,
            commands::save_file,
            commands::picture,
            commands::open_outside,
            commands::openers,
            commands::project_open_in,
            commands::project_dir,
            commands::project_file,
            commands::project_find,
            page::page_open,
            commands::project_changes,
            commands::project_pulls,
            commands::project_diff,
            commands::project_history,
            commands::project_commit,
            commands::project_commit_diff,
            commands::project_commit_picture,
            commands::project_in_vscode,
            commands::project_reveal,
            commands::terminal_open,
            commands::terminal_account,
            commands::terminal_cloud,
            commands::terminal_github,
            commands::terminal_write,
            commands::terminal_resize,
            commands::terminal_busy,
            commands::terminals_busy,
            commands::terminal_close,
            diagnosis::diagnose_toolchain,
            setup::setup_plan,
            setup::setup_apply,
            setup::extensions,
            setup::skill_delete,
            dispatch::dispatch_claim,
            dispatch::dispatch_report,
            dispatch::dispatch_link,
            dispatch::dispatch_links,
            dispatch::dispatch_allow,
            dispatch::dispatch_cancel,
            dispatch::dispatch_retry,
            dispatch::dispatch_accept,
            dispatch::set_auto_dispatch,
            update::update_status,
            update::update_check,
            update::update_auto,
            update::update_restart,
        ])
        .build(tauri::generate_context!())
        .expect("the window could not be created")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                app.state::<App>().close_all();
                app.state::<Updates>().install_on_exit();
            }
        });
}
