//! Linux overlay: a second process of this binary on XWayland, fed over stdin.
//! GNOME paints transparent fullscreen windows black, and Wayland lets no app put a window on a given monitor.
//! An X11 override-redirect window sits exactly where it is put, stays transparent and lets clicks through.
use std::io::{BufRead, Write};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU8, Ordering::SeqCst};
use std::sync::Mutex;
use std::time::Duration;
use tauri::Webview;

/// Probe for the shared monitor: 1 = looking, 2 = the capture thread saw the marker.
pub static PROBE: AtomicU8 = AtomicU8::new(0);

/// The marker the overlay shows while probing: magenta (same in RGB and BGR) at the top left.
pub fn marker(bgra: &[u8], stride: usize) -> bool {
    let i = 4 * stride + 4 * 4;
    bgra.get(i..i + 3).is_some_and(|p| p[0] > 220 && p[1] < 40 && p[2] > 220)
}

struct Proc {
    child: Child,
    screen: Option<(u32, u32)>,
    gen: u64,
}
// ponytail: one overlay per app, so a global; the probe thread reaches it without Tauri state.
static PROC: Mutex<Option<Proc>> = Mutex::new(None);

fn send(p: &mut Proc, line: &str) {
    if let Some(i) = p.child.stdin.as_mut() {
        let _ = writeln!(i, "{line}");
    }
}

fn at(r: [i32; 4]) -> String {
    format!("at {} {} {} {}", r[0], r[1], r[2], r[3])
}

/// Logical rects of the monitors with the shared frame's size: those are what I may be sharing.
fn candidates(webview: &Webview, screen: Option<(u32, u32)>) -> tauri::Result<Vec<[i32; 4]>> {
    let Some((w, h)) = screen else { return Ok(vec![]) };
    let l = |v: i32, s: f64| (v as f64 / s).round() as i32;
    Ok(webview.window().available_monitors()?.into_iter()
        .filter(|m| m.size().width == w && m.size().height == h)
        .map(|m| { let (s, p) = (m.scale_factor(), m.position()); [l(p.x, s), l(p.y, s), l(w as i32, s), l(h as i32, s)] })
        .collect())
}

/// strokes = None closes the overlay. Returns whether the overlay covers the shared monitor (and so is in the capture).
/// A shared window matches no monitor: no overlay then, the strokes show only in the call.
pub fn update(webview: &Webview, strokes: Option<serde_json::Value>, screen: Option<(u32, u32)>) -> tauri::Result<bool> {
    let mut guard = PROC.lock().unwrap();
    let rects = candidates(webview, screen)?;
    let Some(strokes) = strokes.filter(|_| !rects.is_empty()) else {
        if let Some(mut p) = guard.take() {
            let _ = p.child.kill();
            let _ = p.child.wait();
        }
        return Ok(false);
    };
    if guard.is_none() {
        let mut url = webview.url()?;
        url.set_path("/overlay");
        url.set_query(None);
        url.set_fragment(None);
        let child = Command::new(std::env::current_exe()?).arg("--overlay").arg(url.as_str())
            .env("GDK_BACKEND", "x11").stdin(Stdio::piped()).spawn()?;
        *guard = Some(Proc { child, screen: None, gen: 0 });
    }
    let p = guard.as_mut().unwrap();
    send(p, &format!("__overlay({strokes})"));
    if p.screen != screen {
        p.screen = screen;
        p.gen += 1;
        if rects.len() == 1 {
            send(p, &at(rects[0]));
        } else {
            let gen = p.gen;
            std::thread::spawn(move || probe(rects, gen));
        }
    }
    Ok(true)
}

/// Several monitors have the shared size: put the marker on each in turn until my own capture shows it.
fn probe(rects: Vec<[i32; 4]>, gen: u64) {
    let with = |f: &mut dyn FnMut(&mut Proc)| match PROC.lock().unwrap().as_mut() {
        Some(p) if p.gen == gen => { f(p); true }
        _ => false, // overlay closed or a new share started
    };
    let mut hit = rects[0];
    for &r in &rects {
        PROBE.store(1, SeqCst);
        if !with(&mut |p| { send(p, &at(r)); send(p, "__probe(true)"); }) {
            return PROBE.store(0, SeqCst);
        }
        std::thread::sleep(Duration::from_millis(700)); // move, paint, ~10 captured frames at 15 fps
        if PROBE.load(SeqCst) == 2 {
            hit = r;
            break;
        }
    }
    PROBE.store(0, SeqCst);
    with(&mut |p| { send(p, &at(hit)); send(p, "__probe(false)"); });
}

// ponytail: one ringing popup at a time, a new ring replaces it.
static RING: Mutex<Option<Child>> = Mutex::new(None);

/// The incoming-call popup while the app is in the background: query = None closes it.
/// Same XWayland process as the overlay (Wayland lets no app place or raise a window), but it takes clicks.
/// The page reports a button by its URL fragment, which the process prints; the main window acts on it.
pub fn ring(app: &tauri::AppHandle, webview: &Webview, query: Option<String>, rect: Option<[i32; 4]>) -> tauri::Result<()> {
    let mut guard = RING.lock().unwrap();
    if let Some(mut c) = guard.take() {
        let _ = c.kill();
        let _ = c.wait();
    }
    let (Some(q), Some(r)) = (query, rect) else { return Ok(()) };
    let mut url = webview.url()?;
    url.set_path("/ring");
    url.set_query(Some(&q));
    url.set_fragment(None);
    let mut c = Command::new(std::env::current_exe()?).arg("--ring").arg(url.as_str())
        .env("GDK_BACKEND", "x11").stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()?;
    if let Some(i) = c.stdin.as_mut() {
        let _ = writeln!(i, "{}", at(r));
    }
    let out = c.stdout.take();
    let app = app.clone();
    std::thread::spawn(move || {
        for line in out.map(std::io::BufReader::new).into_iter().flat_map(|o| o.lines().map_while(Result::ok)) {
            crate::answer(&app, &line);
        }
    });
    *guard = Some(c);
    Ok(())
}

/// The overlay process: `piecard-desktop --overlay|--ring <url>` with GDK_BACKEND=x11.
/// stdin lines: "at x y w h" places the window, anything else is JavaScript for the page.
/// The overlay lets clicks through; the ring popup prints the fragments its page navigates to.
pub fn child(url: &str, ring: bool) {
    use gtk::prelude::*;
    use std::{cell::RefCell, rc::Rc};
    use webkit2gtk::{LoadEvent, WebView, WebViewExt};
    if gtk::init().is_err() {
        return;
    }
    let win = gtk::Window::new(gtk::WindowType::Popup); // override-redirect: no frame, exact position, on top
    if let Some(s) = WidgetExt::screen(&win) {
        win.set_visual(s.rgba_visual().as_ref());
    }
    win.set_app_paintable(true);
    let view = WebView::new();
    view.set_background_color(&gtk::gdk::RGBA::new(0., 0., 0., 0.));
    // The latest strokes and probe state, replayed once the page has loaded.
    let state: Rc<RefCell<[String; 2]>> = Default::default();
    let s = state.clone();
    view.connect_load_changed(move |v, e| {
        if e == LoadEvent::Finished {
            for js in s.borrow().iter().filter(|j| !j.is_empty()) {
                #[allow(deprecated)]
                v.run_javascript(js, None::<&gtk::gio::Cancellable>, |_| {});
            }
        }
    });
    view.connect_uri_notify(|v| {
        if let Some((_, f)) = v.uri().as_deref().and_then(|u| u.split_once('#')) {
            println!("{f}");
        }
    });
    view.load_uri(url);
    win.add(&view);
    let (tx, rx) = std::sync::mpsc::channel::<Option<String>>();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            if tx.send(Some(line)).is_err() {
                return;
            }
        }
        let _ = tx.send(None); // the app is gone
    });
    gtk::glib::timeout_add_local(Duration::from_millis(16), move || {
        while let Ok(m) = rx.try_recv() {
            let Some(line) = m else {
                gtk::main_quit();
                return gtk::glib::ControlFlow::Break;
            };
            if let Some(r) = line.strip_prefix("at ") {
                let v: Vec<i32> = r.split(' ').filter_map(|n| n.parse().ok()).collect();
                if let [x, y, w, h] = v[..] {
                    win.move_(x, y);
                    win.resize(w, h);
                    win.show_all();
                    if let Some(g) = win.window().filter(|_| !ring) {
                        g.input_shape_combine_region(&gtk::cairo::Region::create(), 0, 0); // clicks go through
                    }
                }
            } else {
                state.borrow_mut()[usize::from(line.starts_with("__probe"))] = line.clone();
                #[allow(deprecated)]
                view.run_javascript(&line, None::<&gtk::gio::Cancellable>, |_| {});
            }
        }
        gtk::glib::ControlFlow::Continue
    });
    gtk::main();
}
