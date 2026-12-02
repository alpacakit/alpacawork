//! The alpacawork desktop app: one window that shows a web address.
//!
//! The address comes from the first command-line argument. Without one, the window shows
//! the bundled start page (`apps/desktop/src`), where the user types an address.

mod address;

use std::error::Error;

use tauri::{App, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const MAIN_WINDOW: &str = "main";

/// Runs the app until its last window closes.
///
/// # Errors
///
/// Returns an error when the command-line address is not usable or the app cannot start.
pub fn run() -> Result<(), Box<dyn Error>> {
    // Checked before Tauri starts: an error from the setup hook would abort the process.
    let start = address::from_args(std::env::args_os().skip(1))?;
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![open_url])
        .setup(move |app| {
            open_main_window(app, start)?;
            Ok(())
        })
        .run(tauri::generate_context!())?;
    Ok(())
}

fn open_main_window(app: &App, start: Option<tauri::Url>) -> tauri::Result<WebviewWindow> {
    let url = start.map_or_else(
        || WebviewUrl::App("index.html".into()),
        WebviewUrl::External,
    );
    WebviewWindowBuilder::new(app, MAIN_WINDOW, url)
        .title("alpacawork")
        .inner_size(1280.0, 800.0)
        .min_inner_size(480.0, 360.0)
        .build()
}

/// Shows `url` in the calling window. Called by the start page.
#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri hands command arguments over by value"
)]
fn open_url(window: WebviewWindow, url: &str) -> Result<(), String> {
    let url = address::parse(url).map_err(|error| error.to_string())?;
    window.navigate(url).map_err(|error| error.to_string())
}
