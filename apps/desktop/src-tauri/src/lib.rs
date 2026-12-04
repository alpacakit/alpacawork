//! The alpacawork desktop window and its local connection settings.

mod address;
mod connection;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod local_setup;
#[cfg(target_os = "macos")]
mod pinch_zoom;

use std::error::Error;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use connection::Connection;
use serde::{Deserialize, Serialize};
#[cfg(not(target_os = "macos"))]
use tauri::menu::Submenu;
use tauri::menu::{Menu, MenuItem};
use tauri::webview::{Color, NewWindowResponse};
use tauri::{
    AppHandle, Manager, State, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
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
            set_window_theme,
            read_server_url,
            save_server_url,
            use_local_server,
            close_connection_settings
        ])
        .menu(connection_menu)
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
            if let WindowEvent::CloseRequested { api, .. } = event
                && window.state::<ConnectionChange>().0.load(Ordering::Acquire)
            {
                api.prevent_close();
                return;
            }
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
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            app.manage(local_setup::LocalSetup::new(
                app.path().resource_dir().ok().as_deref(),
            ));
            let args = address::from_args(std::env::args_os().skip(1));
            let (start, issue) = start_address(app.handle(), &connection, args);
            app.manage(connection);
            app.manage(Mutex::new(()));
            app.manage(ConnectionChange::default());
            let page = WebviewUrl::External(match start {
                Some(url) => url,
                None => Url::parse("about:blank")?,
            });
            let main = WebviewWindowBuilder::new(app, MAIN_WINDOW, page)
                .title("alpacawork")
                .inner_size(1280.0, 800.0)
                .min_inner_size(480.0, 360.0)
                .background_color(INITIAL_BACKGROUND)
                .initialization_script(include_str!("webview.js"))
                .initialization_script(include_str!("external-links.js"))
                .on_new_window(|url, _| {
                    if let Ok(url) = address::parse(url.as_str()) {
                        tauri::async_runtime::spawn_blocking(move || {
                            if let Err(error) = open::that_detached(url.as_str()) {
                                report_error("open link in browser", &error);
                            }
                        });
                    }
                    NewWindowResponse::Deny
                })
                .build()?;
            #[cfg(target_os = "linux")]
            {
                style_native_menu(&main)?;
                color_resize_surface(&main, INITIAL_BACKGROUND)?;
            }
            #[cfg(target_os = "macos")]
            pinch_zoom::allow(&main)?;
            #[cfg(not(any(target_os = "linux", target_os = "macos")))]
            let _ = main;
            if !issue.is_empty() {
                show_connection_settings(app.handle(), "", "", issue)?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())?;
    Ok(())
}

fn start_address(
    app: &AppHandle,
    connection: &Connection,
    args: Result<Option<Url>, address::AddressError>,
) -> (Option<Url>, &'static str) {
    let issue = match args {
        Ok(Some(url)) => return (Some(url), ""),
        Ok(None) => "",
        Err(_) => "invalid",
    };
    let (url, issue) = match connection.load() {
        Ok(url) => (url, issue),
        Err(error) => {
            report_error("read saved server URL", &error);
            (None, "read")
        }
    };
    let url = url.or_else(|| discover_local(app));
    let issue = if url.is_none() && issue.is_empty() {
        "localUnavailable"
    } else {
        issue
    };
    (url, issue)
}

fn discover_local(app: &AppHandle) -> Option<Url> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    if let Some(setup) = app.state::<Option<local_setup::LocalSetup>>().inner() {
        return setup.discover();
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    let _ = app;
    connection::discover_local()
}

fn connection_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let connection = MenuItem::with_id(
        app,
        CONNECTION_MENU,
        "Connection Settings…",
        true,
        Some("CmdOrCtrl+,"),
    )?;
    #[cfg(target_os = "macos")]
    {
        let menu = Menu::default(app)?;
        let items = menu.items()?;
        let app_menu = items
            .first()
            .and_then(tauri::menu::MenuItemKind::as_submenu);
        if let Some(app_menu) = app_menu {
            app_menu.insert(&connection, 1)?;
        }
        Ok(menu)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let app_menu = Submenu::with_items(app, "alpacawork", true, &[&connection])?;
        Menu::with_items(app, &[&app_menu])
    }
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
fn color_resize_surface(window: &WebviewWindow, color: Color) -> tauri::Result<()> {
    let target = window.clone();
    window.run_on_main_thread(move || {
        if let Err(error) = set_resize_surface_color(&target, color) {
            report_error("tint resize background", &error);
        }
    })
}

#[cfg(target_os = "linux")]
fn set_resize_surface_color(window: &WebviewWindow, Color(r, g, b, _): Color) -> tauri::Result<()> {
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
    let dark = match theme {
        "dark" => true,
        "light" => false,
        _ => matches!(parent.theme(), Ok(Theme::Dark)),
    };
    // Match the bundled form's light and dark backgrounds.
    let color = if dark {
        Color(7, 9, 12, 255)
    } else {
        Color(244, 246, 249, 255)
    };
    let settings = WebviewWindowBuilder::new(app, CONNECTION_WINDOW, WebviewUrl::App(page.into()))
        .title("alpacawork")
        .parent(&parent)?
        .center()
        .inner_size(540.0, 480.0)
        .min_inner_size(480.0, 480.0)
        .background_color(color)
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
    #[cfg(target_os = "linux")]
    color_resize_surface(&settings, color)?;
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
    apply_window_background(&window, Color(r, g, b, 255)).map_err(|error| error.to_string())
}

/// A theme the person chose on the page. There is no value for "follow the OS": that is `None`.
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum ChosenTheme {
    Light,
    Dark,
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects the calling webview"
)]
fn set_window_theme(window: WebviewWindow, theme: Option<ChosenTheme>) -> Result<(), String> {
    let theme = theme.map(|theme| match theme {
        ChosenTheme::Light => Theme::Light,
        ChosenTheme::Dark => Theme::Dark,
    });
    choose_window_theme(&window, theme).map_err(|error| error.to_string())
}

/// Sets the macOS app's appearance, which its standard title bars and each page's prefers-color-scheme follow;
/// `None` hands it back to the OS. Elsewhere the window manager and the GTK settings keep control.
#[cfg_attr(
    not(target_os = "macos"),
    expect(
        clippy::unnecessary_wraps,
        clippy::missing_const_for_fn,
        reason = "only macOS forces the native theme"
    )
)]
fn choose_window_theme(window: &WebviewWindow, theme: Option<Theme>) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    window.set_theme(theme)?;
    #[cfg(not(target_os = "macos"))]
    let _ = (window, theme);
    Ok(())
}

fn apply_window_background(window: &WebviewWindow, color: Color) -> tauri::Result<()> {
    window.set_background_color(Some(color))?;
    #[cfg(target_os = "linux")]
    color_resize_surface(window, color)?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ServerUrl {
    current: Option<String>,
    read_failed: bool,
    local_setup_supported: bool,
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects the settings state"
)]
fn read_server_url(app: AppHandle, connection: State<'_, Connection>) -> ServerUrl {
    let current = connection.load();
    if let Err(error) = &current {
        report_error("read saved server URL", error);
    }
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    let local_setup_supported = app
        .state::<Option<local_setup::LocalSetup>>()
        .inner()
        .as_ref()
        .is_some_and(local_setup::LocalSetup::supported);
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    let local_setup_supported = {
        let _ = app;
        false
    };
    ServerUrl {
        read_failed: current.is_err(),
        current: current.ok().flatten().map(String::from),
        local_setup_supported,
    }
}

#[derive(Default)]
struct ConnectionChange(AtomicBool);

impl ConnectionChange {
    fn begin(&self) -> Result<ConnectionChangeGuard<'_>, &'static str> {
        self.0
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| ConnectionChangeGuard(&self.0))
            .map_err(|_| "setupBusy")
    }
}

struct ConnectionChangeGuard<'a>(&'a AtomicBool);

impl Drop for ConnectionChangeGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

#[tauri::command]
async fn save_server_url(
    window: WebviewWindow,
    connection: State<'_, Connection>,
    url: Option<String>,
) -> Result<(), &'static str> {
    let change = window.state::<ConnectionChange>();
    let _guard = change.begin()?;
    let preference = url
        .as_deref()
        .map(address::parse)
        .transpose()
        .map_err(|_| "invalid")?;
    let url = if let Some(url) = &preference {
        url.clone()
    } else {
        let app = window.app_handle().clone();
        tauri::async_runtime::spawn_blocking(move || discover_local(&app))
            .await
            .ok()
            .flatten()
            .ok_or("localUnavailable")?
    };
    set_server(window.app_handle(), &connection, preference.as_ref(), url)
}

#[tauri::command]
async fn use_local_server(
    app: AppHandle,
    connection: State<'_, Connection>,
    language: String,
) -> Result<(), &'static str> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        let change = app.state::<ConnectionChange>();
        let _guard = change.begin()?;
        let setup = app
            .state::<Option<local_setup::LocalSetup>>()
            .inner()
            .clone()
            .ok_or("localUnavailable")?;
        let url = tauri::async_runtime::spawn_blocking(move || {
            let language = match language.as_str() {
                "ja" | "es" | "pt-BR" | "zh-CN" => &language,
                _ => "en",
            };
            setup.connect(language)
        })
        .await
        .map_err(|_| "setupInstall")??;
        set_server(&app, &connection, None, url)
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        let _ = (app, connection, language);
        Err("localUnavailable")
    }
}

fn set_server(
    app: &AppHandle,
    connection: &Connection,
    preference: Option<&Url>,
    url: Url,
) -> Result<(), &'static str> {
    let main = app.get_webview_window(MAIN_WINDOW).ok_or("open")?;
    connection.save(preference).map_err(|error| {
        report_error("save server URL", &error);
        "save"
    })?;
    if let Err(error) = apply_window_background(&main, INITIAL_BACKGROUND) {
        report_error("reset window background", &error);
    }
    if let Err(error) = choose_window_theme(&main, None) {
        report_error("reset window theme", &error);
    }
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
