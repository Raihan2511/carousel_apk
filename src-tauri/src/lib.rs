//! Carousel Studio's Tauri shell: thin commands over carousel-core (plan §1).

mod commands;
mod logging;
mod platform;
mod state;

use std::sync::Arc;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    logging::init();

    let builder = tauri::Builder::default().plugin(tauri_plugin_android_media::init());
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_dialog::init());

    builder
        .setup(|app| {
            // No carousel-core call happens here; engine objects are built on
            // first use (see state.rs).
            let state = state::AppState::new(app.handle())?;
            log::info!(
                target: logging::TAG,
                "start data={} cache={}",
                state.dirs.data.display(),
                state.dirs.cache.display()
            );
            app.manage::<state::Shared>(Arc::new(state));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::pick_images,
            commands::import_files,
            commands::proxy_info,
            commands::new_project,
            commands::save_project,
            commands::open_project,
            commands::close_project,
            commands::list_projects,
            commands::list_project_summaries,
            commands::rename_project,
            commands::duplicate_project,
            commands::delete_project,
            commands::project_thumbnail,
            commands::export_project,
            commands::make_reel,
            commands::reel_progress,
            commands::cancel_reel,
            commands::render_text_preview,
            commands::render_layer_preview,
            commands::render_image_preview,
            commands::measure_text,
            commands::find_faces,
            commands::list_fonts,
            commands::fit_text_box,
            commands::save_to_gallery,
            commands::share_slides,
            commands::gc_sweep,
            commands::device_info,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
