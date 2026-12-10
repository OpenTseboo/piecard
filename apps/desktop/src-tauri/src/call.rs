// Native calls for the Linux app: WebKitGTK as distros build it has no WebRTC, so the LiveKit Rust SDK
// (libwebrtc with the platform audio device) joins the call and the web page only draws the UI.
// Audio, screen share (PipeWire portal), remote video as JPEG frames for the page, and the data channel
// (drawing, cursors, reactions), my camera via V4L2. ponytail: YUYV only; the camera portal
// (Flatpak) and MJPEG-only cameras when someone has one.
// Commands exist on every platform so one handler list fits all; off Linux they report "unsupported".

use std::sync::Mutex;

/// The running call: the page polls `call_state` for changes (version counter, like the overlay strokes)
/// and `call_data` for data packets.
#[derive(Default)]
pub struct Calls(Mutex<Inner>);

#[derive(Default)]
struct Inner {
    version: u64,
    state: serde_json::Value,
    data_seq: u64,
    data: Vec<(u64, serde_json::Value)>,
    #[cfg(target_os = "linux")]
    live: Option<imp::Live>,
}

impl Calls {
    #[allow(dead_code)]
    fn publish(&self, state: serde_json::Value) {
        let mut s = self.0.lock().unwrap();
        s.version += 1;
        s.state = state;
    }
}

type R<T> = Result<T, String>;
#[allow(dead_code)]
fn unsupported<T>() -> R<T> { Err("unsupported".into()) }

#[tauri::command]
pub async fn call_join(app: tauri::AppHandle, url: String, token: String, key: String, input: Option<String>, output: Option<String>) -> R<()> {
    #[cfg(target_os = "linux")]
    return imp::join(app, url, token, key, input, output).await;
    #[cfg(not(target_os = "linux"))]
    { let _ = (app, url, token, key, input, output); unsupported() }
}

/// Microphones, speakers and cameras: `{ input: [{ id, name }], output: [...], camera: [...] }`.
#[tauri::command]
pub async fn call_devices() -> R<serde_json::Value> {
    #[cfg(target_os = "linux")]
    return imp::devices();
    #[cfg(not(target_os = "linux"))]
    unsupported()
}

/// Switch microphone, speaker and/or camera of the running call (no call: nothing to switch, the page keeps the
/// choice for the next join). An empty camera means the first one.
#[tauri::command]
pub async fn call_device(app: tauri::AppHandle, input: Option<String>, output: Option<String>, camera: Option<String>) -> R<()> {
    #[cfg(target_os = "linux")]
    return imp::device(app, input, output, camera).await;
    #[cfg(not(target_os = "linux"))]
    { let _ = (app, input, output, camera); unsupported() }
}

#[tauri::command]
pub fn call_state(calls: tauri::State<Calls>, since: u64) -> Option<(u64, serde_json::Value)> {
    let s = calls.0.lock().unwrap();
    (s.version != since).then(|| (s.version, s.state.clone()))
}

/// Data packets received after `since`: { from, topic, payload }.
#[tauri::command]
pub fn call_data(calls: tauri::State<Calls>, since: u64) -> Vec<(u64, serde_json::Value)> {
    let s = calls.0.lock().unwrap();
    s.data.iter().filter(|(n, _)| *n > since).cloned().collect()
}

/// Send a data packet (encrypted like the media), to everyone or to `to`.
#[tauri::command]
pub async fn call_send(app: tauri::AppHandle, topic: String, payload: Vec<u8>, reliable: bool, to: Option<Vec<String>>) -> R<()> {
    #[cfg(target_os = "linux")]
    return imp::send(app, topic, payload, reliable, to.unwrap_or_default()).await;
    #[cfg(not(target_os = "linux"))]
    { let _ = (app, topic, payload, reliable, to); unsupported() }
}

/// The newest frame of a video track as JPEG, after 8 bytes of frame number (little endian);
/// just the number when nothing is newer than `since`.
#[tauri::command]
pub fn call_frame(calls: tauri::State<Calls>, sid: String, since: u64) -> R<tauri::ipc::Response> {
    #[cfg(target_os = "linux")]
    return imp::frame(&calls, &sid, since).map(tauri::ipc::Response::new);
    #[cfg(not(target_os = "linux"))]
    { let _ = (calls, sid, since); unsupported() }
}

/// Mute or unmute my microphone. Async: the SDK's mute spawns a tokio task, which panics on the main thread
/// where Tauri runs sync commands (crashed the app on the mic button).
#[tauri::command]
pub async fn call_mic(calls: tauri::State<'_, Calls>, on: bool) -> R<()> {
    #[cfg(target_os = "linux")]
    return imp::mic(&calls, on);
    #[cfg(not(target_os = "linux"))]
    { let _ = (calls, on); unsupported() }
}

/// Start (the desktop portal asks what to share) or stop sharing my screen.
#[tauri::command]
pub async fn call_share(app: tauri::AppHandle, on: bool) -> R<()> {
    #[cfg(target_os = "linux")]
    return imp::share(app, on).await;
    #[cfg(not(target_os = "linux"))]
    { let _ = (app, on); unsupported() }
}

/// Turn my camera (`device`: its path, else the first one) on or off.
#[tauri::command]
pub async fn call_cam(app: tauri::AppHandle, on: bool, device: Option<String>) -> R<()> {
    #[cfg(target_os = "linux")]
    return imp::cam(app, on.then(|| device.unwrap_or_default())).await;
    #[cfg(not(target_os = "linux"))]
    { let _ = (app, on, device); unsupported() }
}

/// A phone keypad tone to the SIP participant (phone rooms only).
#[tauri::command]
pub async fn call_dtmf(app: tauri::AppHandle, code: u32, digit: String) -> R<()> {
    #[cfg(target_os = "linux")]
    return imp::dtmf(app, code, digit).await;
    #[cfg(not(target_os = "linux"))]
    { let _ = (app, code, digit); unsupported() }
}

/// My participant attributes (raised hand, drawing).
#[tauri::command]
pub async fn call_attrs(app: tauri::AppHandle, attrs: std::collections::HashMap<String, String>) -> R<()> {
    #[cfg(target_os = "linux")]
    return imp::attrs(app, attrs).await;
    #[cfg(not(target_os = "linux"))]
    { let _ = (app, attrs); unsupported() }
}

/// A guest left: the call switches to a new shared key (index 0, as the JS ExternalE2EEKeyProvider does).
#[tauri::command]
pub fn call_key(calls: tauri::State<Calls>, key: String) -> R<()> {
    #[cfg(target_os = "linux")]
    return imp::key(&calls, key);
    #[cfg(not(target_os = "linux"))]
    { let _ = (calls, key); unsupported() }
}

#[tauri::command]
pub async fn call_leave(app: tauri::AppHandle) -> R<()> {
    #[cfg(target_os = "linux")]
    imp::leave(app).await;
    #[cfg(not(target_os = "linux"))]
    let _ = app;
    Ok(())
}

#[cfg(target_os = "linux")]
mod imp {
    use super::{Calls, R};
    use futures_util::StreamExt;
    use livekit::e2ee::{key_provider::{KeyProvider, KeyProviderOptions}, E2eeOptions, EncryptionType};
    use livekit::prelude::*;
    use livekit::webrtc::desktop_capturer::{CaptureError, DesktopCaptureSourceType, DesktopCapturer, DesktopCapturerOptions};
    use livekit::webrtc::native::yuv_helper;
    use livekit::webrtc::prelude::{I420Buffer, VideoBuffer, VideoFrame, VideoResolution, VideoRotation};
    use livekit::webrtc::video_source::{native::NativeVideoSource, RtcVideoSource};
    use livekit::webrtc::video_stream::native::NativeVideoStream;
    use livekit::{PlatformAudio, PlayoutDeviceId, RecordingDeviceId};
    use serde_json::json;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use tauri::{AppHandle, Manager};

    /// Latest JPEG of a video track. Frames are encoded only while the page asks for them (`want`).
    #[derive(Default)]
    struct Feed {
        seq: u64,
        jpeg: Vec<u8>,
        want: bool,
    }
    type Feeds = Arc<Mutex<HashMap<String, Feed>>>;

    struct Share {
        sid: TrackSid,
        stop: Arc<AtomicBool>,
    }

    pub struct Live {
        room: Arc<Room>,
        keys: Option<KeyProvider>,
        mic: LocalAudioTrack,
        feeds: Feeds,
        share: Option<Share>,
        cam: Option<Share>,
        audio: PlatformAudio, // keeps the microphone and speaker open
    }

    impl Live {
        fn stop(&self) {
            for s in self.share.iter().chain(&self.cam) { s.stop.store(true, Ordering::Relaxed); }
        }
    }

    const MIC: &str = "microphone";
    const KEEP: usize = 2000; // data packets the page can still catch up on
    fn err(e: impl std::fmt::Display) -> String { e.to_string() }

    /// An empty key means a phone room (the SIP participant cannot decrypt): no E2EE at all.
    fn room_options(key: &str) -> (RoomOptions, Option<KeyProvider>) {
        let mut options = RoomOptions::default();
        if key.is_empty() { return (options, None); }
        // Same derivation as livekit-client's ExternalE2EEKeyProvider with a string key: PBKDF2, shared key,
        // no ratcheting, wrong keys never mark the key invalid.
        let opts = KeyProviderOptions { ratchet_window_size: 0, failure_tolerance: -1, ..Default::default() };
        let keys = KeyProvider::with_shared_key(opts, key.as_bytes().to_vec());
        options.encryption = Some(E2eeOptions { encryption_type: EncryptionType::Gcm, key_provider: keys.clone() });
        (options, Some(keys))
    }

    pub async fn join(app: AppHandle, url: String, token: String, key: String, input: Option<String>, output: Option<String>) -> R<()> {
        leave(app.clone()).await;
        let calls = app.state::<Calls>();
        calls.publish(json!({ "status": "connecting" }));
        let (mut options, keys) = room_options(&key);
        let audio = PlatformAudio::new().map_err(err)?;
        // A saved device that is gone (unplugged) leaves the system default.
        if let Some(i) = input { let _ = audio.set_recording_device(&RecordingDeviceId::from_unchecked_guid(&i)); }
        if let Some(o) = output { let _ = audio.set_playout_device(&PlayoutDeviceId::from_unchecked_guid(&o)); }
        let mic = LocalAudioTrack::create_audio_track(MIC, audio.rtc_source());
        options.publish_tracks = vec![(
            LocalTrack::Audio(mic.clone()),
            TrackPublishOptions { source: TrackSource::Microphone, ..Default::default() },
        )];
        let (room, mut events) = match Room::connect(&url, &token, options).await {
            Ok(r) => r,
            Err(e) => {
                let full = e.to_string().to_lowercase().contains("full");
                calls.publish(json!({ "status": if full { "full" } else { "failed" } }));
                return Err(err(e));
            }
        };
        if keys.is_some() { room.e2ee_manager().set_enabled(true); }
        let room = Arc::new(room);
        let feeds = Feeds::default();
        {
            let mut s = calls.0.lock().unwrap();
            s.data.clear();
            s.live = Some(Live { room: room.clone(), keys, mic, feeds: feeds.clone(), share: None, cam: None, audio });
        }
        calls.publish(snapshot(&room));
        tauri::async_runtime::spawn(async move {
            while let Some(e) = events.recv().await {
                let calls = app.state::<Calls>();
                match e {
                    RoomEvent::Disconnected { reason } => {
                        let mut s = calls.0.lock().unwrap();
                        if s.live.as_ref().is_some_and(|l| Arc::ptr_eq(&l.room, &room)) {
                            if let Some(l) = s.live.take() { l.stop(); }
                        }
                        drop(s);
                        calls.publish(json!({ "status": "ended", "reason": format!("{reason:?}") }));
                        break;
                    }
                    RoomEvent::DataReceived { payload, topic, participant, .. } => {
                        let Some(p) = participant else { continue };
                        let mut s = calls.0.lock().unwrap();
                        s.data_seq += 1;
                        let n = s.data_seq;
                        s.data.push((n, json!({ "from": p.identity().to_string(), "topic": topic, "payload": payload.as_slice() })));
                        if s.data.len() > KEEP { s.data.drain(..KEEP / 2); }
                        continue; // nothing to redraw
                    }
                    RoomEvent::TrackSubscribed { track: RemoteTrack::Video(v), publication, .. } => {
                        watch(&feeds, publication.sid().to_string(), v.rtc_track());
                    }
                    RoomEvent::TrackUnsubscribed { publication, .. } => {
                        feeds.lock().unwrap().remove(&publication.sid().to_string());
                    }
                    _ => {}
                }
                calls.publish(snapshot(&room));
            }
        });
        Ok(())
    }

    /// Decode a remote video track; encode its newest frame as JPEG whenever the page asked for one.
    fn watch(feeds: &Feeds, sid: String, track: livekit::webrtc::video_track::RtcVideoTrack) {
        feeds.lock().unwrap().insert(sid.clone(), Feed::default());
        let feeds = feeds.clone();
        tauri::async_runtime::spawn(async move {
            let mut stream = NativeVideoStream::new(track);
            while let Some(frame) = stream.next().await {
                match feeds.lock().unwrap().get(&sid) {
                    None => break, // unsubscribed
                    Some(f) if !f.want => continue,
                    _ => {}
                }
                let jpeg = jpeg(&frame.buffer.to_i420());
                if let Some(f) = feeds.lock().unwrap().get_mut(&sid) {
                    f.seq += 1;
                    f.jpeg = jpeg;
                    f.want = false;
                }
            }
        });
    }

    fn jpeg(b: &I420Buffer) -> Vec<u8> {
        let (w, h) = (b.width(), b.height());
        let (sy, su, sv) = b.strides();
        let (y, u, v) = b.data();
        let mut rgba = vec![0u8; (w * h * 4) as usize];
        // libyuv's "ABGR" is R, G, B, A in memory.
        yuv_helper::i420_to_abgr(y, sy, u, su, v, sv, &mut rgba, w * 4, w as i32, h as i32);
        let mut out = Vec::new();
        let _ = jpeg_encoder::Encoder::new(&mut out, 80).encode(&rgba, w as u16, h as u16, jpeg_encoder::ColorType::Rgba);
        out
    }

    pub fn frame(calls: &Calls, sid: &str, since: u64) -> R<Vec<u8>> {
        let feeds = live(calls, |l| l.feeds.clone())?;
        let mut feeds = feeds.lock().unwrap();
        let f = feeds.get_mut(sid).ok_or("no such video")?;
        f.want = true;
        let mut out = f.seq.to_le_bytes().to_vec();
        if f.seq != since { out.extend_from_slice(&f.jpeg); }
        Ok(out)
    }

    /// What the call page draws: everyone with name, attributes, speaking, microphone, camera and screen, me first.
    /// `cam` and `screen` are track sids for `call_frame`.
    fn snapshot(room: &Room) -> serde_json::Value {
        fn person(p: &Participant) -> serde_json::Value {
            let pubs: Vec<(TrackSource, bool, bool, String)> = match p {
                Participant::Local(p) => p.track_publications().values().map(|t| (t.source(), t.is_muted(), true, t.sid().to_string())).collect(),
                Participant::Remote(p) => p.track_publications().values().map(|t| (t.source(), t.is_muted(), t.track().is_some(), t.sid().to_string())).collect(),
            };
            let on = |s: TrackSource| pubs.iter().find(|(src, muted, has, _)| *src == s && !muted && *has).map(|t| t.3.clone());
            json!({
                "identity": p.identity().to_string(), "name": p.name(), "attributes": p.attributes(), "speaking": p.is_speaking(),
                "mic": on(TrackSource::Microphone).is_some(), "cam": on(TrackSource::Camera), "screen": on(TrackSource::Screenshare),
            })
        }
        let mut people = vec![person(&Participant::Local(room.local_participant()))];
        let mut others: Vec<_> = room.remote_participants().into_values().collect();
        others.sort_by_key(|p| p.identity().to_string());
        people.extend(others.into_iter().map(|p| person(&Participant::Remote(p))));
        json!({ "status": "live", "people": people })
    }

    fn live<T>(calls: &Calls, f: impl FnOnce(&mut Live) -> T) -> R<T> {
        calls.0.lock().unwrap().live.as_mut().map(f).ok_or_else(|| "no call".to_string())
    }

    pub fn devices() -> R<serde_json::Value> {
        let a = PlatformAudio::new().map_err(err)?; // the call's own handle while one runs
        let inputs: Vec<_> = a.recording_devices().map(|d| json!({ "id": d.id.as_str(), "name": d.name })).collect();
        let outputs: Vec<_> = a.playout_devices().map(|d| json!({ "id": d.id.as_str(), "name": d.name })).collect();
        let cameras: Vec<_> = cameras().map(|(n, _)| json!({ "id": n.path().to_string_lossy(), "name": n.name().unwrap_or_default() })).collect();
        Ok(json!({ "input": inputs, "output": outputs, "camera": cameras }))
    }

    pub async fn device(app: AppHandle, input: Option<String>, output: Option<String>, camera: Option<String>) -> R<()> {
        let filming = {
            let calls = app.state::<Calls>();
            let s = calls.0.lock().unwrap();
            let Some(l) = s.live.as_ref() else { return Ok(()) };
            if let Some(i) = input { l.audio.switch_recording_device(&RecordingDeviceId::from_unchecked_guid(&i)).map_err(err)?; }
            if let Some(o) = output { l.audio.switch_playout_device(&PlayoutDeviceId::from_unchecked_guid(&o)).map_err(err)?; }
            l.cam.is_some()
        };
        if let (true, Some(c)) = (filming, camera) { cam(app, Some(c)).await?; }
        Ok(())
    }

    pub fn mic(calls: &Calls, on: bool) -> R<()> {
        let room = live(calls, |l| { if on { l.mic.unmute() } else { l.mic.mute() }; l.room.clone() })?;
        calls.publish(snapshot(&room));
        Ok(())
    }

    pub async fn send(app: AppHandle, topic: String, payload: Vec<u8>, reliable: bool, to: Vec<String>) -> R<()> {
        let room = live(&app.state::<Calls>(), |l| l.room.clone())?;
        let packet = DataPacket { payload, topic: Some(topic), reliable, destination_identities: to.into_iter().map(Into::into).collect() };
        room.local_participant().publish_data(packet).await.map_err(err)
    }

    pub async fn share(app: AppHandle, on: bool) -> R<()> {
        let calls = app.state::<Calls>();
        let (room, feeds, old) = live(&calls, |l| (l.room.clone(), l.feeds.clone(), l.share.take()))?;
        if let Some(old) = old {
            old.stop.store(true, Ordering::Relaxed);
            feeds.lock().unwrap().remove(&old.sid.to_string());
            let _ = room.local_participant().unpublish_track(&old.sid).await;
        }
        if on {
            let src = NativeVideoSource::new(VideoResolution { width: 1920, height: 1080 }, true);
            let track = LocalVideoTrack::create_video_track("screen", RtcVideoSource::Native(src.clone()));
            let opts = TrackPublishOptions { source: TrackSource::Screenshare, ..Default::default() };
            let sid = room.local_participant().publish_track(LocalTrack::Video(track), opts).await.map_err(err)?.sid();
            let stop = Arc::new(AtomicBool::new(false));
            feeds.lock().unwrap().insert(sid.to_string(), Feed::default());
            live(&calls, |l| l.share = Some(Share { sid: sid.clone(), stop: stop.clone() }))?;
            capture(app.clone(), src, feeds, sid.to_string(), stop);
        }
        calls.publish(snapshot(&room));
        Ok(())
    }

    /// Screen capture on its own thread: PipeWire through the desktop portal, which asks the user what to share.
    /// The portal being cancelled ends the share.
    fn capture(app: AppHandle, src: NativeVideoSource, feeds: Feeds, sid: String, stop: Arc<AtomicBool>) {
        std::thread::spawn(move || {
            let mut opts = DesktopCapturerOptions::new(DesktopCaptureSourceType::Generic);
            opts.set_include_cursor(true);
            let failed = Arc::new(AtomicBool::new(false));
            if let Some(mut cap) = DesktopCapturer::new(opts) {
                let f = failed.clone();
                cap.start_capture(None, move |res| match res {
                    Ok(frame) => {
                        let (w, h) = (frame.width(), frame.height());
                        use crate::overlay_x11::{marker, PROBE};
                        if PROBE.load(Ordering::SeqCst) == 1 && marker(frame.data(), frame.stride() as usize) {
                            PROBE.store(2, Ordering::SeqCst);
                        }
                        let mut buf = I420Buffer::new(w as u32, h as u32);
                        let (sy, su, sv) = buf.strides();
                        let (y, u, v) = buf.data_mut();
                        // Desktop frames are BGRA in memory, libyuv's "ARGB".
                        yuv_helper::argb_to_i420(frame.data(), frame.stride(), y, sy, u, su, v, sv, w, h);
                        // My own share on my page too, encoded only while it is shown.
                        let want = feeds.lock().unwrap().get(&sid).is_some_and(|f| f.want);
                        let preview = want.then(|| jpeg(&buf));
                        src.capture_frame(&VideoFrame::new(VideoRotation::VideoRotation0, buf));
                        if let Some(jpeg) = preview {
                            if let Some(f) = feeds.lock().unwrap().get_mut(&sid) { f.seq += 1; f.jpeg = jpeg; f.want = false; }
                        }
                    }
                    Err(CaptureError::Permanent) => f.store(true, Ordering::Relaxed),
                    Err(CaptureError::Temporary) => {}
                });
                while !stop.load(Ordering::Relaxed) && !failed.load(Ordering::Relaxed) {
                    cap.capture_frame();
                    std::thread::sleep(std::time::Duration::from_millis(66)); // ~15 fps
                }
            } else {
                failed.store(true, Ordering::Relaxed);
            }
            if failed.load(Ordering::Relaxed) && !stop.load(Ordering::Relaxed) {
                tauri::async_runtime::spawn(async move { let _ = share(app, false).await; });
            }
        });
    }

    /// `device`: None turns the camera off, an empty path picks the first camera.
    pub async fn cam(app: AppHandle, device: Option<String>) -> R<()> {
        let calls = app.state::<Calls>();
        let (room, feeds, old) = live(&calls, |l| (l.room.clone(), l.feeds.clone(), l.cam.take()))?;
        if let Some(old) = old {
            old.stop.store(true, Ordering::Relaxed);
            feeds.lock().unwrap().remove(&old.sid.to_string());
            let _ = room.local_participant().unpublish_track(&old.sid).await;
            // ponytail: the old thread lets go of its camera within a frame; a wait beats an EBUSY on a switch.
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        if let Some(path) = device {
            let (dev, w, h, stride) = camera(&path)?;
            let src = NativeVideoSource::new(VideoResolution { width: w, height: h }, false);
            let track = LocalVideoTrack::create_video_track("camera", RtcVideoSource::Native(src.clone()));
            let opts = TrackPublishOptions { source: TrackSource::Camera, ..Default::default() };
            let sid = room.local_participant().publish_track(LocalTrack::Video(track), opts).await.map_err(err)?.sid();
            let stop = Arc::new(AtomicBool::new(false));
            feeds.lock().unwrap().insert(sid.to_string(), Feed::default());
            live(&calls, |l| l.cam = Some(Share { sid: sid.clone(), stop: stop.clone() }))?;
            film(app.clone(), dev, (w, h, stride), src, feeds, sid.to_string(), stop);
        }
        calls.publish(snapshot(&room));
        Ok(())
    }

    /// Video capture devices (not the metadata nodes beside them), in /dev/video order.
    fn cameras() -> impl Iterator<Item = (v4l::context::Node, v4l::Device)> {
        let mut nodes = v4l::context::enum_devices();
        nodes.sort_by_key(|n| n.index());
        nodes.into_iter().filter_map(|n| {
            let dev = v4l::Device::with_path(n.path()).ok()?;
            dev.query_caps().ok()?.capabilities.contains(v4l::capability::Flags::VIDEO_CAPTURE).then_some((n, dev))
        })
    }

    /// The chosen camera (a path; gone or empty: the first one that works) in YUYV (every UVC webcam does),
    /// 640x480 or what it offers instead.
    fn camera(path: &str) -> R<(v4l::Device, u32, u32, u32)> {
        use v4l::video::Capture;
        let mut all: Vec<_> = cameras().collect();
        if let Some(i) = all.iter().position(|(n, _)| n.path().to_str() == Some(path)) { all.swap(0, i); } // ponytail: swap, the rest's order hardly matters
        for (_, dev) in all {
            let Ok(mut f) = dev.format() else { continue };
            (f.width, f.height, f.fourcc) = (640, 480, v4l::FourCC::new(b"YUYV"));
            match dev.set_format(&f) {
                Ok(f) if f.fourcc == v4l::FourCC::new(b"YUYV") => return Ok((dev, f.width, f.height, f.stride)),
                _ => continue,
            }
        }
        Err("no camera".into())
    }

    /// Camera frames on their own thread; the camera failing (unplugged) turns it off.
    fn film(app: AppHandle, dev: v4l::Device, (w, h, stride): (u32, u32, u32), src: NativeVideoSource, feeds: Feeds, sid: String, stop: Arc<AtomicBool>) {
        use v4l::io::traits::CaptureStream;
        std::thread::spawn(move || {
            let failed = match v4l::prelude::MmapStream::with_buffers(&dev, v4l::buffer::Type::VideoCapture, 4) {
                Err(_) => true,
                Ok(mut stream) => {
                    stream.set_timeout(std::time::Duration::from_secs(3));
                    loop {
                        if stop.load(Ordering::Relaxed) { break false }
                        let Ok((data, _)) = stream.next() else { break true };
                        let mut buf = I420Buffer::new(w, h);
                        yuyv_to_i420(data, stride as usize, &mut buf);
                        let want = feeds.lock().unwrap().get(&sid).is_some_and(|f| f.want);
                        let preview = want.then(|| jpeg(&buf));
                        src.capture_frame(&VideoFrame::new(VideoRotation::VideoRotation0, buf));
                        if let Some(jpeg) = preview {
                            if let Some(f) = feeds.lock().unwrap().get_mut(&sid) { f.seq += 1; f.jpeg = jpeg; f.want = false; }
                        }
                    }
                }
            };
            if failed && !stop.load(Ordering::Relaxed) {
                tauri::async_runtime::spawn(async move { let _ = cam(app, None).await; });
            }
        });
    }

    /// Packed 4:2:2 (Y0 U Y1 V) to planar 4:2:0: every Y, chroma from the even rows.
    fn yuyv_to_i420(src: &[u8], stride: usize, buf: &mut I420Buffer) {
        let (w, h) = (buf.width() as usize, buf.height() as usize);
        let (sy, su, sv) = buf.strides();
        let (sy, su, sv) = (sy as usize, su as usize, sv as usize);
        let (y, u, v) = buf.data_mut();
        for r in 0..h.min(src.len() / stride) {
            let row = &src[r * stride..][..w * 2];
            for x in 0..w { y[r * sy + x] = row[x * 2]; }
            if r % 2 == 0 {
                for k in 0..w / 2 {
                    u[r / 2 * su + k] = row[k * 4 + 1];
                    v[r / 2 * sv + k] = row[k * 4 + 3];
                }
            }
        }
    }

    pub async fn dtmf(app: AppHandle, code: u32, digit: String) -> R<()> {
        let room = live(&app.state::<Calls>(), |l| l.room.clone())?;
        room.local_participant().publish_dtmf(SipDTMF { code, digit, destination_identities: vec![] }).await.map_err(err)
    }

    pub async fn attrs(app: AppHandle, attrs: HashMap<String, String>) -> R<()> {
        let room = live(&app.state::<Calls>(), |l| l.room.clone())?;
        room.local_participant().set_attributes(attrs).await.map_err(err)
    }

    pub fn key(calls: &Calls, key: String) -> R<()> {
        live(calls, |l| { if let Some(k) = &l.keys { k.set_shared_key(key.into_bytes(), 0); } })
    }

    pub async fn leave(app: AppHandle) {
        let live = app.state::<Calls>().0.lock().unwrap().live.take();
        if let Some(l) = live {
            l.stop();
            let _ = l.room.close().await;
        }
    }

    #[cfg(test)]
    mod tests {
        use super::room_options;

        #[test]
        fn empty_key_means_no_e2ee() {
            assert!(room_options("").0.encryption.is_none());
            assert!(room_options("k").0.encryption.is_some());
        }
    }
}
