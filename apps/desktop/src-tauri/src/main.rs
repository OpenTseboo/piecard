// PieCard desktop: a thin shell around the tenant's web app.
// The local page (src/index.html) picks the server; everything else is the web client.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, Url, Webview, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_updater::UpdaterExt;

/// Latest strokes for the overlay window, with a counter so it only redraws on change.
#[derive(Default)]
struct Strokes(Mutex<(u64, serde_json::Value)>);

/// The local connect page. Its origin differs per platform.
fn home(hash: &str) -> Url {
    let base = if cfg!(windows) { "http://tauri.localhost/index.html" } else { "tauri://localhost/index.html" };
    Url::parse(&format!("{base}{hash}")).unwrap()
}

/// piecard://join/<token>?domain=<tenant> -> "#join=<tenant>/<token>" for the connect page,
/// which checks the server and asks before opening it.
fn join_hash(arg: &str) -> Option<String> {
    let u = Url::parse(arg).ok()?;
    if u.scheme() != "piecard" || u.host_str()? != "join" {
        return None;
    }
    let token = u.path().trim_start_matches('/');
    let domain = u.query_pairs().find(|(k, _)| k == "domain")?.1.to_string();
    let ok = |s: &str, extra: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || extra.contains(c));
    (ok(token, "-_") && ok(&domain, ".-:")).then(|| format!("#join={domain}/{token}"))
}

fn open_links(app: &AppHandle, args: impl IntoIterator<Item = String>) {
    let Some(w) = app.get_webview_window("main") else { return };
    for hash in args.into_iter().filter_map(|a| join_hash(&a)) {
        let _ = w.navigate(home(&hash));
    }
    let _ = w.unminimize();
    let _ = w.set_focus();
}

/// Called by the web client while I share my screen: strokes = null closes the overlay.
/// ponytail: the overlay covers the primary monitor; sharing a window or another monitor misaligns it.
#[tauri::command]
fn overlay(app: AppHandle, webview: Webview, state: tauri::State<Strokes>, strokes: Option<serde_json::Value>) -> tauri::Result<()> {
    let existing = app.get_webview_window("overlay");
    let Some(strokes) = strokes else {
        if let Some(w) = existing {
            w.close()?;
        }
        return Ok(());
    };
    {
        let mut s = state.0.lock().unwrap();
        *s = (s.0 + 1, strokes);
    }
    if existing.is_none() {
        let mut url = webview.url()?;
        url.set_path("/overlay");
        url.set_query(None);
        url.set_fragment(None);
        let win = webview.window();
        // Wayland does not report a primary monitor; fall back to the app's monitor, then fullscreen.
        let m = match win.primary_monitor()? {
            Some(m) => Some(m),
            None => win.current_monitor()?,
        };
        let mut b = WebviewWindowBuilder::new(&app, "overlay", WebviewUrl::External(url))
            .title("PieCard Markierungen")
            .transparent(true)
            .decorations(false)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .focused(false)
            .resizable(false)
            // Keeps the strokes out of my own capture (Windows/macOS), so viewers do not see them twice.
            .content_protected(true);
        b = match m {
            Some(m) => {
                let (pos, size) = (m.position().to_logical::<f64>(m.scale_factor()), m.size().to_logical::<f64>(m.scale_factor()));
                b.position(pos.x, pos.y).inner_size(size.width, size.height)
            }
            None => b.fullscreen(true),
        };
        let w = b.build()?;
        w.set_ignore_cursor_events(true)?;
    }
    Ok(())
}

/// The Linux webview (WebKitGTK as Debian/Ubuntu build it) has no WebRTC: the call page asks to continue in the
/// system browser. Opens only the asking page's own http(s) URL, never one the page passes in.
#[tauri::command]
fn open_in_browser(webview: Webview) -> tauri::Result<()> {
    let url = webview.url()?;
    if !matches!(url.scheme(), "https" | "http") {
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    let opener = "xdg-open";
    #[cfg(target_os = "macos")]
    let opener = "open";
    #[cfg(windows)]
    let opener = "explorer";
    std::process::Command::new(opener).arg(url.as_str()).spawn()?;
    Ok(())
}

/// Appends PieCard/<version> to the engine's user agent, so the device list shows the app, not "Safari" or "Edge".
/// macOS: tauri.macos.conf.json (WKWebView has no getter for its default).
fn user_agent(w: &WebviewWindow) -> tauri::Result<()> {
    #[cfg(target_os = "linux")]
    w.with_webview(|wv| {
        use webkit2gtk::{SettingsExt, WebViewExt};
        if let Some(s) = wv.inner().settings() {
            s.set_user_agent_with_application_details(Some("PieCard"), Some(env!("CARGO_PKG_VERSION")));
        }
    })?;
    #[cfg(windows)]
    w.with_webview(|wv| unsafe {
        use webview2_com::{take_pwstr, Microsoft::Web::WebView2::Win32::ICoreWebView2Settings2};
        use windows::core::{Interface, HSTRING, PWSTR};
        let set = || -> windows::core::Result<()> {
            let s = wv.controller().CoreWebView2()?.Settings()?.cast::<ICoreWebView2Settings2>()?;
            let mut ua = PWSTR::null();
            s.UserAgent(&mut ua)?;
            s.SetUserAgent(&HSTRING::from(format!("{} PieCard/{}", take_pwstr(ua), env!("CARGO_PKG_VERSION"))))
        };
        let _ = set();
    })?;
    let _ = w;
    Ok(())
}

/// Polled by the overlay page. ponytail: polling at 20 Hz; push via events if it ever shows up in profiles.
#[tauri::command]
fn overlay_strokes(state: tauri::State<Strokes>, since: u64) -> Option<(u64, serde_json::Value)> {
    let s = state.0.lock().unwrap();
    (s.0 != since).then(|| s.clone())
}

/// Installs a newer signed release and restarts. Runs at start (and from the menu), so it never cuts into a call.
/// ponytail: no periodic check; an app left open for weeks updates on its next start.
async fn update(app: AppHandle) {
    if let Err(e) = try_update(&app).await {
        eprintln!("update failed: {e}");
    }
}

async fn try_update(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    // Endpoint in tauri.conf.json: latest.json of the newest release in the public repo.
    if let Some(u) = app.updater()?.check().await? {
        u.download_and_install(|_, _| {}, || {}).await?; // checks the signature against plugins.updater.pubkey
        app.restart();
    }
    Ok(())
}

fn main() {
    #[allow(deprecated)] // same provider the updater plugin installs
    let _ = rustls::crypto::ring::default_provider().install_default();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _| open_links(app, argv)))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Strokes::default())
        .invoke_handler(tauri::generate_handler![overlay, overlay_strokes, open_in_browser])
        .menu(|app| {
            let switch = MenuItem::with_id(app, "workspaces", "Workspaces …", true, Some("CmdOrCtrl+Shift+O"))?;
            let update = MenuItem::with_id(app, "update", "Nach Updates suchen", true, None::<&str>)?;
            Menu::with_items(app, &[
                &Submenu::with_items(app, "PieCard", true, &[&switch, &update, &PredefinedMenuItem::separator(app)?, &PredefinedMenuItem::quit(app, None)?])?,
                &Submenu::with_items(app, "Bearbeiten", true, &[
                    &PredefinedMenuItem::undo(app, None)?, &PredefinedMenuItem::redo(app, None)?, &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::cut(app, None)?, &PredefinedMenuItem::copy(app, None)?, &PredefinedMenuItem::paste(app, None)?,
                    &PredefinedMenuItem::select_all(app, None)?,
                ])?,
            ])
        })
        .on_menu_event(|app, e| {
            if e.id() == "update" {
                tauri::async_runtime::spawn(update(app.clone()));
            }
            if e.id() == "workspaces" {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.navigate(home("#list"));
                }
            }
        })
        .setup(|app| {
            user_agent(&app.get_webview_window("main").expect("main window"))?;
            #[cfg(any(target_os = "linux", windows))]
            let _ = app.deep_link().register_all(); // dev builds; installers register the scheme themselves
            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |e| open_links(&handle, e.urls().into_iter().map(|u| u.to_string())));
            if let Some(urls) = app.deep_link().get_current()? {
                open_links(app.handle(), urls.into_iter().map(|u| u.to_string()));
            }
            if !cfg!(debug_assertions) {
                tauri::async_runtime::spawn(update(app.handle().clone()));
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running PieCard");
}

#[cfg(test)]
mod tests {
    use super::join_hash;

    #[test]
    fn deep_links() {
        assert_eq!(join_hash("piecard://join/abc-1_x?domain=chat.example:8443").as_deref(), Some("#join=chat.example:8443/abc-1_x"));
        assert_eq!(join_hash("piecard://join/abc?domain=evil.example/x"), None);
        assert_eq!(join_hash("piecard://join/a%2Fb?domain=a.example"), None);
        assert_eq!(join_hash("piecard://other/abc?domain=a.example"), None);
        assert_eq!(join_hash("https://join/abc?domain=a.example"), None);
    }
}
