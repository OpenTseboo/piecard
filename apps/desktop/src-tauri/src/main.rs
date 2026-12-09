// PieCard desktop: a thin shell around the tenant's web app.
// The local page (src/index.html) picks the server; everything else is the web client.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod call;

use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, Url, Webview, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_updater::UpdaterExt;

/// Latest strokes for the overlay window, with a counter so it only redraws on change,
/// and the shared frame size the window was placed for.
#[derive(Default)]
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
/// ponytail: matched by size; of several equal monitors it takes one without PieCard on it.
/// A shared window matches none, so the overlay falls back to the primary/app monitor and is misaligned.
/// Returns whether the strokes end up in my own capture (Linux has no content protection), so the page does not draw them twice.
#[tauri::command]
fn overlay(app: AppHandle, webview: Webview, state: tauri::State<Strokes>, strokes: Option<serde_json::Value>, screen: Option<(u32, u32)>) -> tauri::Result<bool> {
    let existing = app.get_webview_window("overlay");
    let Some(strokes) = strokes else {
        *state.1.lock().unwrap() = None;
        if let Some(w) = existing {
            w.close()?;
        }
        return Ok(false);
    };
    {
        let mut s = state.0.lock().unwrap();
        *s = (s.0 + 1, strokes);
    }
    let w = match existing {
        Some(_) if *state.1.lock().unwrap() == screen => return Ok(cfg!(target_os = "linux") && fits(&webview.window(), screen)?),
        Some(w) => w,
        None => {
            let mut url = webview.url()?;
            url.set_path("/overlay");
            url.set_query(None);
            url.set_fragment(None);
            let w = WebviewWindowBuilder::new(&app, "overlay", WebviewUrl::External(url))
                .title("PieCard Markierungen")
                .transparent(true)
                .decorations(false)
                .shadow(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .focused(false)
                .resizable(false)
                // Keeps the strokes out of my own capture (Windows/macOS), so viewers do not see them twice.
                .content_protected(true)
                .build()?;
            w.set_ignore_cursor_events(true)?;
            w
        }
    };
    *state.1.lock().unwrap() = screen;
    place(&w, &webview.window(), screen)?;
    Ok(cfg!(target_os = "linux") && fits(&webview.window(), screen)?)
}

/// Some monitor has the shared frame's size: the overlay covers exactly what I share.
fn fits(app_win: &tauri::Window, screen: Option<(u32, u32)>) -> tauri::Result<bool> {
    Ok(app_win.available_monitors()?.iter().any(|m| screen == Some((m.size().width, m.size().height))))
}

/// Covers the monitor whose size is the shared frame's, else the primary one, else the app's.
fn place(w: &WebviewWindow, app_win: &tauri::Window, screen: Option<(u32, u32)>) -> tauri::Result<()> {
    let all = app_win.available_monitors()?;
    let cur = app_win.current_monitor()?.map(|m| *m.position());
    let fits: Vec<usize> = (0..all.len()).filter(|&i| screen == Some((all[i].size().width, all[i].size().height))).collect();
    let by_pos = |p: Option<tauri::PhysicalPosition<i32>>| p.and_then(|p| all.iter().position(|m| *m.position() == p));
    // Wayland does not report a primary monitor.
    let Some(i) = fits.iter().copied().find(|&i| Some(*all[i].position()) != cur).or(fits.first().copied())
        .or_else(|| by_pos(app_win.primary_monitor().ok().flatten().map(|m| *m.position())))
        .or_else(|| by_pos(cur))
    else {
        return w.set_fullscreen(true);
    };
    let m = &all[i];
    w.set_position(*m.position())?;
    w.set_size(*m.size())?;
    // Wayland ignores positions: GTK puts a fullscreen window on the given monitor (GDK numbers them like available_monitors).
    #[cfg(target_os = "linux")]
    {
        let w2 = w.clone();
        w.run_on_main_thread(move || {
            use gtk::prelude::{GtkWindowExt, WidgetExt};
            if let Ok(g) = w2.gtk_window() {
                if let Some(s) = WidgetExt::screen(&g) { g.fullscreen_on_monitor(&s, i as i32); }
            }
        })?;
    }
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
        .manage(call::Calls::default())
        .invoke_handler(tauri::generate_handler![
            overlay, overlay_strokes,
            call::call_join, call::call_state, call::call_data, call::call_send, call::call_frame, call::call_share, call::call_mic, call::call_attrs, call::call_key, call::call_leave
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
