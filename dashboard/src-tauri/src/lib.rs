mod engine;
mod settings;

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            settings::load_settings,
            settings::save_settings,
            engine::inspect_engine
        ])
        .run(tauri::generate_context!())
        .expect("error while running AgentGuard desktop dashboard");
}
