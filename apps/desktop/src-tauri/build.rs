fn main() {
    // Declaring the app's own commands generates a permission for each, so a command is
    // callable only from windows whose capability grants it (see capabilities/).
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["open_url"])),
    )
    .expect("failed to run the Tauri build script");
}
