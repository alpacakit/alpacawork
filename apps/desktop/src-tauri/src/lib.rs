//! The alpacawork desktop window and its local connection settings.

mod address;
mod connection;
mod installer;
mod local_discovery;
#[cfg(target_os = "macos")]
mod pinch_zoom;

use std::error::Error;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use connection::{Connection, Phase, ServerConnection, Target};
use installer::{Adapter, Installer, Outcome, Step};
use local_discovery::LocalDiscovery;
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
const RELOAD_MENU: &str = "reload";
const WAITING_PAGE: &str = "waiting.html";
const ONBOARDING_SIZE: tauri::LogicalSize<f64> = tauri::LogicalSize::new(540.0, 480.0);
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
            open_waiting_connection_settings,
            try_server_connection,
            local_server_status,
            probe_local_connection,
            set_window_background,
            set_window_theme,
            read_server_url,
            install_local_server,
            cancel_local_install,
            open_install_log,
            connect_server_url,
            close_connection_settings
        ])
        .menu(connection_menu)
        .on_menu_event(|app, event| {
            if event.id() == CONNECTION_MENU {
                let app = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    if let Err(error) = show_connection_settings(&app, "", "", false) {
                        report_error("open connection settings", &error);
                    }
                });
            } else if event.id() == RELOAD_MENU
                && let Err(error) = reload_main(app)
            {
                report_error("reload the window", &error);
            }
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event
                && window.state::<ConnectionChange>().0.load(Ordering::Acquire)
            {
                api.prevent_close();
                if window.label() == CONNECTION_WINDOW {
                    window.state::<Installer>().cancel();
                }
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
            let args = address::from_args(std::env::args_os().skip(1));
            let (target, issue) = start_address(&connection, args);
            app.manage(ServerConnection::new(target)?);
            app.manage(connection);
            app.manage(Mutex::new(()));
            app.manage(ConnectionChange::default());
            app.manage(Installer::default());
            app.manage(StartupWindow::default());
            let main =
                WebviewWindowBuilder::new(app, MAIN_WINDOW, WebviewUrl::App(WAITING_PAGE.into()))
                    .title("alpacawork")
                    .inner_size(ONBOARDING_SIZE.width, ONBOARDING_SIZE.height)
                    .center()
                    .min_inner_size(480.0, 360.0)
                    .background_color(INITIAL_BACKGROUND)
                    .initialization_script(include_str!("webview.js"))
                    .on_new_window(|url, _| {
                        if let Ok(url) = address::parse(url.as_str()) {
                            tauri::async_runtime::spawn_blocking(move || {
                                if let Err(error) = open::that_detached(url.as_str()) {
                                    report_error("open link in browser", &error);
                                }
                            });
                        }
                        NewWindowResponse::Deny
                    });
            // Windows' webview would reload on Ctrl+R by itself, without the page's
            // chance to protect unsaved input; the app's Reload handles the key.
            #[cfg(target_os = "windows")]
            let main = main.browser_accelerator_keys(false);
            // Let each webview deliver file drops to the web composer: WKWebView on
            // macOS and WebView2 on Windows otherwise replace the page with the file.
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            let main = main
                .disable_drag_drop_handler()
                .initialization_script(include_str!("file-drop.js"));
            let main = main.build()?;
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
                show_connection_settings(app.handle(), "", "", false)?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())?;
    Ok(())
}

fn start_address(
    connection: &Connection,
    args: Result<Option<Url>, address::AddressError>,
) -> (Target, &'static str) {
    let issue = match args {
        Ok(Some(url)) => return (Target::Address(url), ""),
        Ok(None) => "",
        Err(_) => "invalid",
    };
    match connection.load() {
        Ok(url) => (url.map_or(Target::Local, Target::Address), issue),
        Err(error) => {
            report_error("read saved server URL", &error);
            (Target::Local, "read")
        }
    }
}

fn waiting_url() -> Url {
    let base = if cfg!(target_os = "windows") {
        "http://tauri.localhost/"
    } else {
        "tauri://localhost/"
    };
    Url::parse(base)
        .and_then(|url| url.join(WAITING_PAGE))
        .expect("bundled waiting page URL")
}

fn is_waiting(window: &WebviewWindow) -> bool {
    window.label() == MAIN_WINDOW && window.url().is_ok_and(|url| url == waiting_url())
}

fn reload_main(app: &AppHandle) -> tauri::Result<()> {
    let main = app
        .get_webview_window(MAIN_WINDOW)
        .ok_or(tauri::Error::WindowNotFound)?;
    // The shortcut belongs to the main window. It must not discard edits in
    // Connection Settings, including on macOS where the menu is app-wide.
    if !main.is_focused()? {
        return Ok(());
    }
    main.eval(if is_waiting(&main) {
        "window.dispatchEvent(new Event('alpacawork:retry-connection'))"
    } else {
        "window.alpacaworkDesktop?.requestReload()"
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum ConnectionAttempt {
    Waiting,
    Connected,
    Automatic,
}

#[tauri::command]
async fn try_server_connection(window: WebviewWindow) -> Result<ConnectionAttempt, &'static str> {
    if !is_waiting(&window) {
        return Err("open");
    }
    let connection = window.state::<ServerConnection>();
    let change = window.state::<ConnectionChange>();
    let Phase::Waiting(target) = connection.phase() else {
        return Ok(ConnectionAttempt::Connected);
    };
    if change.0.load(Ordering::Acquire) {
        return Ok(ConnectionAttempt::Waiting);
    }
    let Target::Address(url) = &target else {
        return Ok(ConnectionAttempt::Automatic);
    };
    if !connection.responds(url).await {
        return Ok(ConnectionAttempt::Waiting);
    }
    // Give an explicit connection change priority over a background check.
    let Ok(_guard) = change.begin() else {
        return Ok(ConnectionAttempt::Waiting);
    };
    if !is_waiting(&window) || connection.phase() != Phase::Waiting(target.clone()) {
        return Ok(ConnectionAttempt::Waiting);
    }
    navigate_server(&window, url.clone())?;
    connection.set_phase(Phase::Manual);
    Ok(ConnectionAttempt::Connected)
}

#[tauri::command]
async fn local_server_status(window: WebviewWindow) -> Result<LocalDiscovery, &'static str> {
    if !is_waiting(&window) {
        return Err("open");
    }
    let connection = window.state::<ServerConnection>();
    let change = window.state::<ConnectionChange>();
    // An explicit choice takes precedence over the automatic connection.
    if change.0.load(Ordering::Acquire) || connection.phase() != Phase::Waiting(Target::Local) {
        return Ok(LocalDiscovery::Stopped);
    }
    let discovery = local_discovery::discover(&connection).await;
    let Ok(guard) = change.begin() else {
        return Ok(LocalDiscovery::Stopped);
    };
    if !is_waiting(&window) || connection.phase() != Phase::Waiting(Target::Local) {
        return Ok(LocalDiscovery::Stopped);
    }
    if let LocalDiscovery::Serving { server } = &discovery {
        navigate_server(&window, server.url.clone())?;
        connection.set_phase(server.clone().phase());
        drop(guard);
        if let Some(settings) = window.app_handle().get_webview_window(CONNECTION_WINDOW) {
            // The first-run form can close itself without discarding an address in progress.
            let _ = settings
                .eval("window.dispatchEvent(new Event('alpacawork:local-server-connected'))");
        }
    }
    Ok(discovery)
}

#[derive(Serialize)]
#[serde(tag = "status", content = "url", rename_all = "camelCase")]
enum LocalProbe {
    Inactive,
    Pending,
    Serving,
    Moved(Url),
}

/// Called only by the main window on loopback. Check the live origin before
/// discovery, then allow the page to take the new address through its draft guard.
#[tauri::command]
async fn probe_local_connection(window: WebviewWindow) -> LocalProbe {
    let connection = window.state::<ServerConnection>();
    let change = window.state::<ConnectionChange>();
    if change.0.load(Ordering::Acquire) {
        return LocalProbe::Pending;
    }
    let previous = connection.phase();
    let Phase::Local {
        server,
        replacement,
    } = &previous
    else {
        return LocalProbe::Inactive;
    };
    let Ok(page) = window.url() else {
        return LocalProbe::Inactive;
    };
    let same_origin = |url: &Url| page.origin() == url.origin();
    if let Some(url) = replacement.as_ref().filter(|url| same_origin(url)) {
        // A replacement is promoted only after the window actually reaches it.
        let server = server.with_url(url.clone());
        if let Ok(_guard) = change.begin()
            && connection.phase() == previous
            && window.url().is_ok_and(|url| url.origin() == page.origin())
        {
            connection.set_phase(server.phase());
        }
        return LocalProbe::Pending;
    }
    if !same_origin(&server.url) {
        return LocalProbe::Inactive;
    }
    let discovered = match local_discovery::discover(&connection).await {
        LocalDiscovery::Serving { server: found } if server.same_workspace(&found) => {
            Some(found.url)
        }
        _ => None,
    };
    let serving = discovered.as_ref() == Some(&server.url);
    let replacement = discovered.filter(|url| url != &server.url);
    let Ok(_guard) = change.begin() else {
        return LocalProbe::Pending;
    };
    if connection.phase() != previous
        || !window.url().is_ok_and(|url| url.origin() == page.origin())
    {
        return LocalProbe::Pending;
    }
    connection.set_phase(Phase::Local {
        server: server.clone(),
        replacement: replacement.clone(),
    });
    match replacement {
        Some(url) => LocalProbe::Moved(url),
        None if serving => LocalProbe::Serving,
        None => LocalProbe::Pending,
    }
}

fn connection_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let connection = MenuItem::with_id(
        app,
        CONNECTION_MENU,
        "Connection Settings…",
        true,
        Some("CmdOrCtrl+,"),
    )?;
    let reload = MenuItem::with_id(app, RELOAD_MENU, "Reload", true, Some("CmdOrCtrl+R"))?;
    #[cfg(target_os = "macos")]
    {
        let menu = Menu::default(app)?;
        let items = menu.items()?;
        let app_menu = items
            .first()
            .and_then(tauri::menu::MenuItemKind::as_submenu);
        if let Some(app_menu) = app_menu {
            app_menu.insert_items(&[&connection, &reload], 1)?;
        }
        Ok(menu)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let app_menu = Submenu::with_items(app, "alpacawork", true, &[&connection, &reload])?;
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
    first_run: bool,
) -> tauri::Result<()> {
    let creation = app.state::<Mutex<()>>();
    let _guard = creation.lock().expect("connection window creation lock");
    if let Some(window) = app.get_webview_window(CONNECTION_WINDOW) {
        return window.set_focus();
    }

    let query = Url::parse_with_params(
        "app:/",
        [
            ("lang", locale),
            ("theme", theme),
            ("firstRun", if first_run { "1" } else { "" }),
        ],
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
        Color(235, 239, 247, 255)
    };
    let builder = WebviewWindowBuilder::new(app, CONNECTION_WINDOW, WebviewUrl::App(page.into()))
        .title("alpacawork")
        .parent(&parent)?
        .center()
        .inner_size(ONBOARDING_SIZE.width, ONBOARDING_SIZE.height)
        .min_inner_size(480.0, 480.0)
        .background_color(color)
        // The settings document never navigates or opens other pages.
        .on_navigation(|url| {
            (url.scheme() == "tauri" && url.host_str() == Some("localhost")
                || url.scheme() == "http" && url.host_str() == Some("tauri.localhost"))
                && url.path() == "/index.html"
        })
        .on_new_window(|_, _| NewWindowResponse::Deny);
    #[cfg(target_os = "windows")]
    let builder = builder.browser_accelerator_keys(false);
    let settings = builder.build()?;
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
    connection_settings(&app, &locale, dark, false)
}

fn connection_settings(
    app: &AppHandle,
    locale: &str,
    dark: bool,
    first_run: bool,
) -> Result<(), &'static str> {
    // Window creation from an IPC callback must run off the UI thread on Windows.
    let locale = match locale {
        "en" | "ja" | "es" | "pt-BR" | "zh-CN" => locale,
        _ => "",
    };
    let theme = if dark { "dark" } else { "light" };
    show_connection_settings(app, locale, theme, first_run).map_err(|error| {
        report_error("open connection settings", &error);
        "open"
    })
}

#[tauri::command]
async fn open_waiting_connection_settings(
    window: WebviewWindow,
    locale: String,
    dark: bool,
    first_run: Option<bool>,
) -> Result<(), &'static str> {
    if !is_waiting(&window) {
        return Err("open");
    }
    connection_settings(
        window.app_handle(),
        &locale,
        dark,
        first_run.unwrap_or(false),
    )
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

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects the settings state"
)]
fn read_server_url(connection: State<'_, Connection>) -> Option<String> {
    let current = connection.load();
    if let Err(error) = &current {
        report_error("read saved server URL", error);
    }
    current.ok().flatten().map(String::from)
}

#[derive(Default)]
struct StartupWindow(AtomicBool);

#[derive(Default)]
struct ConnectionChange(AtomicBool);

impl ConnectionChange {
    fn begin(&self) -> Result<ConnectionChangeGuard<'_>, &'static str> {
        self.0
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| ConnectionChangeGuard(&self.0))
            .map_err(|_| "save")
    }
}

struct ConnectionChangeGuard<'a>(&'a AtomicBool);

impl Drop for ConnectionChangeGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

fn install_log(app: &AppHandle) -> tauri::Result<PathBuf> {
    Ok(app.path().app_log_dir()?.join("install.log"))
}

#[tauri::command]
async fn install_local_server(
    window: WebviewWindow,
    connection: State<'_, Connection>,
    lang: String,
    progress: tauri::ipc::Channel<Step>,
) -> Result<Outcome, &'static str> {
    let app = window.app_handle();
    let change = app.state::<ConnectionChange>();
    let guard = change.begin()?;
    let installer = app.state::<Installer>();
    let mut installation = installer.begin().ok_or("install")?;
    let server = app.state::<ServerConnection>();
    let already_serving = matches!(
        local_discovery::discover(&server).await,
        LocalDiscovery::Serving { .. }
    );
    if installation.is_cancelled() {
        return Ok(Outcome::Cancelled);
    }
    if !already_serving {
        let adapter = Adapter::for_os(std::env::consts::OS);
        let log = install_log(app).map_err(|error| {
            report_error("locate the installer log", &error);
            "install"
        })?;
        let Some(script) = adapter.script() else {
            let _ = installer::open_log(&log).and_then(|mut file| {
                writeln!(file, "Desktop installation is unavailable on {adapter:?}")
            });
            return Ok(Outcome::Unsupported);
        };
        let script = app
            .path()
            .resolve(script, tauri::path::BaseDirectory::Resource)
            .map_err(|error| {
                report_error("locate the installer", &error);
                "install"
            })?;
        let lang = match lang.as_str() {
            "ja" | "es" | "pt-BR" | "zh-CN" => lang.as_str(),
            _ => "en",
        };
        let outcome = installation
            .run(adapter, &script, lang, &log, |step| {
                let _ = progress.send(step);
            })
            .await
            .unwrap_or_else(|error| {
                report_error("run the installer", &error);
                let _ = installer::open_log(&log).and_then(|mut file| writeln!(file, "{error}"));
                Outcome::Other
            });
        if outcome != Outcome::Done {
            return Ok(outcome);
        }
    }
    drop(installation);
    let accepted = accept_connection(&window, &connection, None, guard).await?;
    Ok(if accepted {
        Outcome::Done
    } else {
        Outcome::Cancelled
    })
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects installer state"
)]
fn cancel_local_install(installer: State<'_, Installer>) {
    installer.cancel();
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects the app handle"
)]
fn open_install_log(app: AppHandle) -> Result<(), &'static str> {
    let path = install_log(&app).map_err(|_| "open")?;
    open::that_detached(path).map_err(|error| {
        report_error("open the installer log", &error);
        "open"
    })
}

#[tauri::command]
async fn connect_server_url(
    window: WebviewWindow,
    connection: State<'_, Connection>,
    url: String,
) -> Result<bool, &'static str> {
    let change = window.state::<ConnectionChange>();
    let guard = change.begin()?;
    let preference = window
        .state::<ServerConnection>()
        .verify_address(&url)
        .await?;
    accept_connection(&window, &connection, Some(preference), guard).await
}

async fn accept_connection(
    settings: &WebviewWindow,
    connection: &Connection,
    preference: Option<Url>,
    guard: ConnectionChangeGuard<'_>,
) -> Result<bool, &'static str> {
    let app = settings.app_handle();
    let main = app.get_webview_window(MAIN_WINDOW).ok_or("open")?;
    if !confirm_connection_change(&main, settings).await? {
        return Ok(false);
    }
    persist_server(connection, preference.as_ref())?;
    let server = app.state::<ServerConnection>();
    if let Some(url) = preference {
        navigate_server(&main, url)?;
        server.set_phase(Phase::Manual);
        return Ok(true);
    }
    server.set_phase(Phase::Waiting(Target::Local));
    if !is_waiting(&main) {
        return navigate_server(&main, waiting_url()).map(|()| true);
    }
    drop(guard);
    main.eval("window.dispatchEvent(new Event('alpacawork:retry-connection'))")
        .map(|()| true)
        .map_err(|error| {
            report_error("retry the selected connection", &error);
            "navigate"
        })
}

async fn confirm_connection_change(
    main: &WebviewWindow,
    settings: &WebviewWindow,
) -> Result<bool, &'static str> {
    if is_waiting(main) {
        return Ok(true);
    }
    let warning: String = evaluate_confirmation(
        main,
        "window.alpacaworkDesktop?.connectionChangeWarning?.()",
    )
    .await?;
    if warning.is_empty() {
        return Ok(true);
    }
    // Present the confirmation in the window the person is using.
    let message = serde_json::to_string(&warning).expect("warning serializes as a string");
    evaluate_confirmation(settings, format!("window.confirm({message})")).await
}

async fn evaluate_confirmation<T: serde::de::DeserializeOwned>(
    window: &WebviewWindow,
    script: impl Into<String>,
) -> Result<T, &'static str> {
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    window
        .eval_with_callback(script, move |value| {
            let _ = sender.try_send(value);
        })
        .map_err(|error| {
            report_error("confirm connection change", &error);
            "save"
        })?;
    let Ok(Some(result)) = tokio::time::timeout(Duration::from_secs(120), receiver.recv()).await
    else {
        report_error(
            "confirm connection change",
            &std::io::Error::other("the webview did not respond"),
        );
        return Err("save");
    };
    serde_json::from_str(&result).map_err(|error| {
        report_error("read connection confirmation", &error);
        "save"
    })
}

fn persist_server(connection: &Connection, url: Option<&Url>) -> Result<(), &'static str> {
    connection.save(url).map_err(|error| {
        report_error("save server URL", &error);
        "save"
    })
}

fn navigate_server(main: &WebviewWindow, url: Url) -> Result<(), &'static str> {
    if let Err(error) = apply_window_background(main, INITIAL_BACKGROUND) {
        report_error("reset window background", &error);
    }
    // The bundled waiting page follows the OS. Server pages supply their own
    // theme when they appear, so keep the current one while moving to them.
    if url == waiting_url()
        && let Err(error) = choose_window_theme(main, None)
    {
        report_error("reset window theme", &error);
    }
    let navigation = if is_waiting(main) {
        if url != waiting_url()
            && !main.state::<StartupWindow>().0.swap(true, Ordering::AcqRel)
            && let Err(error) = main
                .set_size(tauri::LogicalSize::new(1280.0, 800.0))
                .and_then(|()| main.center())
        {
            report_error("size the workspace window", &error);
        }
        // The waiting page is a launch surface and must not become a Back
        // destination in the workspace.
        let address = serde_json::to_string(url.as_str()).expect("URL serializes as a string");
        main.eval(format!("window.location.replace({address})"))
    } else {
        main.navigate(url)
    };
    navigation.map_err(|error| {
        report_error("open server URL", &error);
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
