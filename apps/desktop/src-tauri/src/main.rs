// PieCard desktop: a thin shell around the tenant's web app.
// The local page (src/index.html) picks the server; everything else is the web client.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod call;
#[cfg(target_os = "linux")]
mod overlay_x11;

use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, Url, Webview, WebviewWindow};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_updater::UpdaterExt;

/// Latest strokes for the overlay window, with a counter so it only redraws on change,
/// and the shared frame size the window was placed for.
#[derive(Default)]
#[cfg_attr(target_os = "linux", allow(dead_code))] // Linux: overlay_x11
struct Strokes(Mutex<(u64, serde_json::Value)>, Mutex<Option<(u32, u32)>>);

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
/// screen = size of the shared frame: the overlay goes on the monitor of that size.
/// Returns whether the strokes end up in my own capture (Linux has no content protection), so the page does not draw them twice.
#[tauri::command]
fn overlay(app: AppHandle, webview: Webview, state: tauri::State<Strokes>, strokes: Option<serde_json::Value>, screen: Option<(u32, u32)>) -> tauri::Result<bool> {
    #[cfg(target_os = "linux")]
    {
        let _ = (app, state);
        overlay_x11::update(&webview, strokes, screen)
    }
    #[cfg(not(target_os = "linux"))]
    {
        overlay_window(app, webview, state, strokes, screen)?;
        Ok(false)
    }
}

/// Windows/macOS: a transparent always-on-top window, kept out of my capture.
/// ponytail: on the monitor of the shared size (the first of several), else the primary one; a shared window misaligns it.
#[cfg(not(target_os = "linux"))]
fn overlay_window(app: AppHandle, webview: Webview, state: tauri::State<Strokes>, strokes: Option<serde_json::Value>, screen: Option<(u32, u32)>) -> tauri::Result<()> {
    let existing = app.get_webview_window("overlay");
    let Some(strokes) = strokes else {
        *state.1.lock().unwrap() = None;
        if let Some(w) = existing {
            w.close()?;
        }
        return Ok(());
    };
    {
        let mut s = state.0.lock().unwrap();
        *s = (s.0 + 1, strokes);
    }
    let w = match existing {
        Some(_) if *state.1.lock().unwrap() == screen => return Ok(()),
        Some(w) => w,
        None => {
            let mut url = webview.url()?;
            url.set_path("/overlay");
            url.set_query(None);
            url.set_fragment(None);
            let w = tauri::WebviewWindowBuilder::new(&app, "overlay", tauri::WebviewUrl::External(url))
                .additional_browser_args(BROWSER_ARGS)
                .title("PieCard Markierungen")
                .transparent(true)
                .decorations(false)
                .shadow(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .focused(false)
                .resizable(false)
                // Keeps the strokes out of my own capture, so viewers do not see them twice.
                .content_protected(true)
                .build()?;
            w.set_ignore_cursor_events(true)?;
            w
        }
    };
    *state.1.lock().unwrap() = screen;
    let win = webview.window();
    let all = win.available_monitors()?;
    let m = all.iter().find(|m| screen == Some((m.size().width, m.size().height))).cloned()
        .or(win.primary_monitor()?).or(win.current_monitor()?);
    match m {
        Some(m) => { w.set_position(*m.position())?; w.set_size(*m.size())?; }
        None => w.set_fullscreen(true)?,
    }
    Ok(())
}

/// Called by the web client while a call rings: query (call details for /ring) = None closes the popup.
/// The popup sits on top in the bottom right corner of the monitor with the app window.
#[tauri::command]
fn ring(app: AppHandle, webview: Webview, query: Option<String>) -> tauri::Result<()> {
    let (w, h, gap) = (380.0, 200.0, 24.0);
    let win = webview.window();
    let rect = win.current_monitor()?.or(win.primary_monitor()?).map(|m| {
        let (p, z) = (m.position().to_logical::<f64>(m.scale_factor()), m.size().to_logical::<f64>(m.scale_factor()));
        [(p.x + z.width - w - gap) as i32, (p.y + z.height - h - gap) as i32, w as i32, h as i32]
    });
    #[cfg(target_os = "linux")]
    return overlay_x11::ring(&app, &webview, query, rect);
    #[cfg(not(target_os = "linux"))]
    {
        if let Some(old) = app.get_webview_window("ring") {
            old.close()?;
        }
        let (Some(q), Some(r)) = (query, rect) else { return Ok(()) };
        let mut url = webview.url()?;
        url.set_path("/ring");
        url.set_query(Some(&q));
        url.set_fragment(None);
        tauri::WebviewWindowBuilder::new(&app, "ring", tauri::WebviewUrl::External(url))
            .additional_browser_args(BROWSER_ARGS)
            .title("PieCard")
            .inner_size(r[2] as f64, r[3] as f64)
            .position(r[0] as f64, r[1] as f64)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .focused(false)
            .resizable(false)
            .build()?;
        Ok(())
    }
}

/// Calls get their own window, so the chats stay usable in the main window. Async: building a window in a sync command can deadlock on Windows.
/// path = "/call/<id>?…" or "/phone/call/<id>" opens or reuses it;
/// None closes it, if the caller is the call window (leaving a call that runs in the main window changes nothing).
#[tauri::command]
async fn call_window(app: AppHandle, webview: Webview, path: Option<String>) -> tauri::Result<()> {
    let Some(path) = path else {
        if webview.window().label() == "call" {
            webview.window().close()?;
        }
        return Ok(());
    };
    let mut url = webview.url()?;
    let (p, q) = path.split_once('?').unwrap_or((&path, ""));
    if !p.starts_with("/call/") && !p.starts_with("/phone/call/") {
        return Ok(());
    }
    url.set_path(p);
    url.set_query(Some(q).filter(|q| !q.is_empty()));
    url.set_fragment(None);
    if let Some(w) = app.get_webview_window("call") {
        if w.url()?.path() != p {
            w.navigate(url)?;
        }
        let _ = w.unminimize();
        return w.set_focus();
    }
    let w = tauri::WebviewWindowBuilder::new(&app, "call", tauri::WebviewUrl::External(url))
        .additional_browser_args(BROWSER_ARGS)
        .title("PieCard – Call")
        .inner_size(1100.0, 760.0)
        .min_inner_size(480.0, 360.0)
        .build()?;
    user_agent(&w)
}

/// A button in the ring popup (Windows/macOS; Linux reads it from the popup process).
#[tauri::command]
fn ring_answer(app: AppHandle, action: String) {
    answer(&app, &action);
}

/// Windows: the main window's additionalBrowserArgs (tauri.conf.json). Every window needs the same args, WebView2 refuses
/// windows with different args on one data directory. Sound without a click first: a call must ring right after start.
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

/// Brings the app forward and hands the popup's button to the page in the main window.
fn answer(app: &AppHandle, action: &str) {
    let Some(w) = app.get_webview_window("main") else { return };
    if !matches!(action, "video" | "audio" | "decline") {
        return;
    }
    if action != "decline" {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
    let _ = w.eval(format!("window.__ring?.('{action}')"));
}

/// Appends PieCard/<version> to the engine's user agent, so the device list shows the app, not "Safari" or "Edge".
/// Linux: also lets sound play without a click first.
/// macOS: tauri.macos.conf.json (WKWebView has no getter for its default).
fn user_agent(w: &WebviewWindow) -> tauri::Result<()> {
    #[cfg(target_os = "linux")]
    w.with_webview(|wv| {
        use webkit2gtk::{SettingsExt, WebViewExt};
        if let Some(s) = wv.inner().settings() {
            s.set_user_agent_with_application_details(Some("PieCard"), Some(env!("CARGO_PKG_VERSION")));
            // a call must ring right after the app starts, before anyone clicked into it (Windows: tauri.conf.json)
            s.set_media_playback_requires_user_gesture(false);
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
    #[cfg(target_os = "linux")]
    if let [_, flag, url] = &std::env::args().collect::<Vec<_>>()[..] {
        if flag == "--overlay" || flag == "--ring" {
            return overlay_x11::child(url, flag == "--ring");
        }
    }
    #[allow(deprecated)] // same provider the updater plugin installs
    let _ = rustls::crypto::ring::default_provider().install_default();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _| open_links(app, argv)))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Strokes::default())
        .manage(call::Calls::default())
        .invoke_handler(tauri::generate_handler![
            overlay, overlay_strokes, ring, ring_answer, call_window,
            call::call_join, call::call_devices, call::call_device, call::call_state, call::call_data, call::call_send, call::call_frame, call::call_share, call::call_cam, call::call_mic, call::call_attrs, call::call_dtmf, call::call_key, call::call_leave
        ])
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
        .on_window_event(|w, e| {
            // Closing the call window leaves the call: the native call (Linux) lives in the app, not in the page.
            if w.label() == "call" && matches!(e, tauri::WindowEvent::Destroyed) {
                tauri::async_runtime::spawn(call::call_leave(w.app_handle().clone()));
            }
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
