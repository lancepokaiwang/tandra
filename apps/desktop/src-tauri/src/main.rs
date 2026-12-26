// Without this, Windows opens a console next to the window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod dispatch;

use commands::App;
use tandra_core::Store;
use tauri::webview::PageLoadEvent;
use tauri::{Manager, RunEvent};

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(
            // The window decides itself what to do with a link.
            tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build(),
        )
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
            commands::chat_open,
            commands::chat_prepare,
            commands::chat_send,
            commands::chat_set,
            commands::chat_answer,
            commands::chat_interrupt,
            commands::chat_look,
            commands::chat_stop,
            commands::chat_close,
            commands::open_tasks,
            commands::project_tasks,
            commands::project_conversations,
            commands::delete_conversation,
            commands::recent_activity,
            commands::work,
            commands::agents,
            commands::tokens,
            commands::save_picture,
            commands::subscription_usage,
            commands::add_project,
            commands::project_dir,
            commands::project_file,
            commands::project_changes,
            commands::project_pulls,
            commands::project_diff,
            commands::project_in_vscode,
            commands::project_reveal,
            commands::terminal_open,
            commands::terminal_write,
            commands::terminal_resize,
            commands::terminal_close,
            dispatch::dispatch_claim,
            dispatch::dispatch_report,
            dispatch::dispatch_allow,
            dispatch::dispatch_cancel,
            dispatch::dispatch_retry,
            dispatch::dispatch_accept,
            dispatch::set_auto_dispatch,
        ])
        .build(tauri::generate_context!())
        .expect("the window could not be created")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                app.state::<App>().close_all();
            }
        });
}
