//! Trackpad pinch zoom on macOS, as in Safari and the browser screen.
//!
//! `WKWebView` turns magnification off by default and Wry has no setting for it,
//! so the main window turns it on once. Magnification scales the rendered page
//! like a picture; layout, scrolling and the page's own zoom stay as they are.

use tauri::WebviewWindow;

// The one property Wry does not expose needs a call into WebKit.
#[allow(unsafe_code)]
pub fn allow(window: &WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|webview| {
        // SAFETY: on macOS `inner` is this window's WKWebView, which lives as long
        // as the window, and `with_webview` runs this closure on the main thread.
        let view = unsafe { &*webview.inner().cast::<objc2_web_kit::WKWebView>() };
        unsafe { view.setAllowsMagnification(true) };
    })
}
