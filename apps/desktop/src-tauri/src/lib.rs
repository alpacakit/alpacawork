//! The alpacawork desktop app: one window that shows a web address.
//!
//! The address comes from the first command-line argument. Without one, the window shows
//! the bundled start page (`apps/desktop/src`), where the user types an address.

mod address;

use std::error::Error;

use address::AddressError;
use tauri::{WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use url::Url;

const MAIN_WINDOW: &str = "main";

/// Runs the app until its last window closes.
///
/// # Errors
///
/// Returns an error when the app cannot start or its window cannot open.
pub fn run() -> Result<(), Box<dyn Error>> {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![open_url])
        .setup(|app| {
            let start = match address::from_args(std::env::args_os().skip(1)) {
                Ok(Some(url)) => WebviewUrl::External(url),
                Ok(None) => start_page(None)?,
                // A desktop app launched from a file manager has no terminal to print to.
                Err(error) => start_page(Some(&error))?,
            };
            WebviewWindowBuilder::new(app, MAIN_WINDOW, start)
                .title("alpacawork")
                .inner_size(1280.0, 800.0)
                .min_inner_size(480.0, 360.0)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())?;
    Ok(())
}

/// The bundled start page, showing `error` under its address field.
fn start_page(error: Option<&AddressError>) -> Result<WebviewUrl, url::ParseError> {
    let Some(error) = error else {
        return Ok(WebviewUrl::App("index.html".into()));
    };
    // Only the query is used; the base is a placeholder for building it.
    let page = Url::parse_with_params("app:/index.html", [("error", error.to_string())])?;
    Ok(WebviewUrl::App(
        format!("index.html?{}", page.query().unwrap_or_default()).into(),
    ))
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
