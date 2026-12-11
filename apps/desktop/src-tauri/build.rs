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
            "local_server_status",
            "probe_local_connection",
            "set_window_background",
            "set_window_theme",
            "read_server_url",
            "install_local_server",
            "cancel_local_install",
            "open_install_log",
            "connect_server_url",
            "close_connection_settings",
        ]),
    ))
    .expect("failed to run the Tauri build script");
}
