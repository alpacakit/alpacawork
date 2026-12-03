//! The alpacawork desktop window and its local connection settings.

mod address;
mod connection;

use std::error::Error;
use std::sync::Mutex;

use connection::Connection;
use serde::Serialize;
use tauri::menu::{Menu, MenuItem, Submenu};
use tauri::webview::{Color, NewWindowResponse};
use tauri::{
    AppHandle, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use url::Url;

const MAIN_WINDOW: &str = "main";
const CONNECTION_WINDOW: &str = "connection";
const CONNECTION_MENU: &str = "connection-settings";
// Keep the webview's fallback error text readable before any server theme is known.
const INITIAL_BACKGROUND: Color = Color(118, 118, 118, 255);

/// Runs the app until its windows close.
///
/// # Errors
///
/// Returns an error when the app cannot start or its windows cannot open.
pub fn run() -> Result<(), Box<dyn Error>> {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            open_connection_settings,
            set_window_background,
            read_server_url,
            save_server_url,
            close_connection_settings
        ])
        .menu(|app| {
            let connection = MenuItem::with_id(
                app,
                CONNECTION_MENU,
                "Connection Settings…",
                true,
                Some("CmdOrCtrl+,"),
            )?;
            let app_menu = Submenu::with_items(app, "alpacawork", true, &[&connection])?;
            Menu::with_items(app, &[&app_menu])
        })
        .on_menu_event(|app, event| {
            if event.id() == CONNECTION_MENU {
                let app = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    if let Err(error) = show_connection_settings(&app, "", "", "") {
                        report_error("open connection settings", &error);
                    }
                });
            }
        })
        .on_window_event(|window, event| {
            if window.label() == MAIN_WINDOW
                && matches!(event, WindowEvent::Destroyed)
                && let Some(settings) = window.app_handle().get_webview_window(CONNECTION_WINDOW)
                && let Err(error) = settings.destroy()
            {
                report_error("close connection settings", &error);
            }
        })
        .setup(|app| {
            let connection = Connection::new(&app.path().app_config_dir()?);
            let args = address::from_args(std::env::args_os().skip(1));
            let (start, issue) = match args {
                Ok(Some(url)) => (url, ""),
                Ok(None) => match connection.load() {
                    Ok(url) => (url, ""),
                    Err(error) => {
                        report_error("read saved server URL", &error);
                        (Connection::default_url(), "read")
                    }
                },
                Err(_) => (
                    connection
                        .load()
                        .unwrap_or_else(|_| Connection::default_url()),
                    "invalid",
                ),
            };
            app.manage(connection);
            app.manage(Mutex::new(()));
            let main = WebviewWindowBuilder::new(app, MAIN_WINDOW, WebviewUrl::External(start))
                .title("alpacawork")
                .inner_size(1280.0, 800.0)
                .min_inner_size(480.0, 360.0)
                .background_color(INITIAL_BACKGROUND)
                .initialization_script(include_str!("webview.js"))
                .build()?;
            #[cfg(target_os = "linux")]
            {
                style_native_menu(&main)?;
                color_resize_surface(&main, INITIAL_BACKGROUND)?;
            }
            #[cfg(not(target_os = "linux"))]
            let _ = main;
            if !issue.is_empty() {
                show_connection_settings(app.handle(), "", "", issue)?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())?;
    Ok(())
}

#[cfg(target_os = "linux")]
fn style_native_menu(window: &WebviewWindow) -> Result<(), Box<dyn Error>> {
    use gtk::prelude::*;

    let menu = window
        .default_vbox()?
        .children()
        .into_iter()
        .find_map(|child| child.downcast::<gtk::MenuBar>().ok());
    if let Some(menu) = menu {
        // Use the system menu colors while tinting the area behind the webview.
        let style = gtk::CssProvider::new();
        style.load_from_data(b"menubar { background-color: @theme_bg_color; }")?;
        menu.style_context()
            .add_provider(&style, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn color_resize_surface(window: &WebviewWindow, Color(r, g, b, _): Color) -> tauri::Result<()> {
    use gtk::gdk::prelude::WindowExtManual;
    use gtk::prelude::WidgetExt;

    // X11 fills newly exposed pixels before GTK and WebKit paint.
    if let Some(surface) = window.gtk_window()?.window() {
        let channel = |value| f64::from(value) / 255.0;
        let fill = gtk::cairo::SolidPattern::from_rgb(channel(r), channel(g), channel(b));
        surface.set_background_pattern(Some(fill.as_ref()));
    }
    Ok(())
}

/// Only the bundled window can read and save settings. The server page can ask to show it.
fn show_connection_settings(
    app: &AppHandle,
    locale: &str,
    theme: &str,
    issue: &str,
) -> tauri::Result<()> {
    let creation = app.state::<Mutex<()>>();
    let _guard = creation.lock().expect("connection window creation lock");
    if let Some(window) = app.get_webview_window(CONNECTION_WINDOW) {
        return window.set_focus();
    }

    let query = Url::parse_with_params(
        "app:/",
        [("lang", locale), ("theme", theme), ("issue", issue)],
    )
    .expect("connection window query");
    let page = format!("index.html?{}", query.query().unwrap_or_default());
    let parent = app
        .get_webview_window(MAIN_WINDOW)
        .ok_or(tauri::Error::WindowNotFound)?;
    let settings = WebviewWindowBuilder::new(app, CONNECTION_WINDOW, WebviewUrl::App(page.into()))
        .title("alpacawork")
        .parent(&parent)?
        .center()
        .inner_size(540.0, 280.0)
        .min_inner_size(480.0, 250.0)
        // The settings document never navigates or opens other pages.
        .on_navigation(|url| {
            (url.scheme() == "tauri" && url.host_str() == Some("localhost")
                || url.scheme() == "http" && url.host_str() == Some("tauri.localhost"))
                && url.path() == "/index.html"
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;
    #[cfg(not(target_os = "macos"))]
    settings.hide_menu()?;
    #[cfg(target_os = "macos")]
    let _ = settings;
    Ok(())
}

#[tauri::command]
async fn open_connection_settings(
    app: AppHandle,
    locale: String,
    dark: bool,
) -> Result<(), &'static str> {
    // Window creation from an IPC callback must run off the UI thread on Windows.
    let locale = match locale.as_str() {
        "en" | "ja" | "es" | "pt-BR" | "zh-CN" => &locale,
        _ => "",
    };
    let theme = if dark { "dark" } else { "light" };
    show_connection_settings(&app, locale, theme, "").map_err(|error| {
        report_error("open connection settings", &error);
        "open"
    })
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects the calling webview"
)]
fn set_window_background(window: WebviewWindow, rgb: [u8; 3]) -> Result<(), String> {
    let [r, g, b] = rgb;
    let color = Color(r, g, b, 255);
    #[cfg(target_os = "linux")]
    {
        let target = window.clone();
        window
            .run_on_main_thread(move || {
                if let Err(error) = color_resize_surface(&target, color) {
                    report_error("tint resize background", &error);
                }
            })
            .map_err(|error| error.to_string())?;
    }
    window
        .set_background_color(Some(color))
        .map_err(|error| error.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ServerUrl {
    current: String,
    default_url: String,
    read_failed: bool,
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects the settings state"
)]
fn read_server_url(connection: State<'_, Connection>) -> ServerUrl {
    let default = Connection::default_url();
    let current = connection.load();
    if let Err(error) = &current {
        report_error("read saved server URL", error);
    }
    ServerUrl {
        default_url: default.to_string(),
        read_failed: current.is_err(),
        current: current.unwrap_or(default).into(),
    }
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects the calling webview"
)]
fn save_server_url(
    window: WebviewWindow,
    connection: State<'_, Connection>,
    url: &str,
) -> Result<(), &'static str> {
    let main = window
        .app_handle()
        .get_webview_window(MAIN_WINDOW)
        .ok_or("open")?;
    let url = address::parse(url).map_err(|_| "invalid")?;
    connection.save(&url).map_err(|error| {
        report_error("save server URL", &error);
        "save"
    })?;
    main.navigate(url).map_err(|error| {
        report_error("open saved server URL", &error);
        "navigate"
    })
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects the calling webview"
)]
fn close_connection_settings(window: WebviewWindow) -> Result<(), &'static str> {
    window.close().map_err(|error| {
        report_error("close connection settings", &error);
        "close"
    })
}

#[expect(clippy::print_stderr, reason = "report faults to the app launcher")]
fn report_error(action: &str, error: &dyn Error) {
    eprintln!("alpacawork desktop: could not {action}: {error}");
}
