fn main() {
    // Declaring the app's own commands generates a permission for each, so a command is
    // callable only from windows whose capability grants it (see capabilities/).
    println!("cargo:rerun-if-changed=src/webview.js");
    println!("cargo:rerun-if-changed=icons");
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "open_connection_settings",
            "open_waiting_connection_settings",
            "try_server_connection",
            "probe_local_connection",
            "set_window_background",
            "set_window_theme",
            "read_server_url",
            "save_server_url",
            "use_local_server",
            "close_connection_settings",
        ]),
    ))
    .expect("failed to run the Tauri build script");
}
