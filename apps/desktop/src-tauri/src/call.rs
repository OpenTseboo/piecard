// Native calls for the Linux app: WebKitGTK as distros build it has no WebRTC, so the LiveKit Rust SDK
// (libwebrtc with the platform audio device) joins the call and the web page only draws the UI.
// ponytail: audio only; camera and screen share stay with the browser engines (Windows, macOS).
// Commands exist on every platform so one handler list fits all; off Linux they report "unsupported".

use std::sync::Mutex;

/// The running call: the page polls `call_state` for changes (version counter, like the overlay strokes).
#[derive(Default)]
pub struct Calls(Mutex<Inner>);

#[derive(Default)]
struct Inner {
    version: u64,
    state: serde_json::Value,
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

#[tauri::command]
pub async fn call_join(app: tauri::AppHandle, url: String, token: String, key: String) -> R<()> {
    #[cfg(target_os = "linux")]
    return imp::join(app, url, token, key).await;
    #[cfg(not(target_os = "linux"))]
    { let _ = (app, url, token, key); Err("unsupported".into()) }
}

#[tauri::command]
pub fn call_state(calls: tauri::State<Calls>, since: u64) -> Option<(u64, serde_json::Value)> {
    let s = calls.0.lock().unwrap();
    (s.version != since).then(|| (s.version, s.state.clone()))
}

/// Mute or unmute my microphone.
#[tauri::command]
pub fn call_mic(calls: tauri::State<Calls>, on: bool) -> R<()> {
    #[cfg(target_os = "linux")]
    return imp::mic(&calls, on);
    #[cfg(not(target_os = "linux"))]
    { let _ = (calls, on); Err("unsupported".into()) }
}

/// My participant attributes (raised hand).
#[tauri::command]
pub async fn call_attrs(app: tauri::AppHandle, attrs: std::collections::HashMap<String, String>) -> R<()> {
    #[cfg(target_os = "linux")]
    return imp::attrs(app, attrs).await;
    #[cfg(not(target_os = "linux"))]
    { let _ = (app, attrs); Err("unsupported".into()) }
}

/// A guest left: the call switches to a new shared key (index 0, as the JS ExternalE2EEKeyProvider does).
#[tauri::command]
pub fn call_key(calls: tauri::State<Calls>, key: String) -> R<()> {
    #[cfg(target_os = "linux")]
    return imp::key(&calls, key);
    #[cfg(not(target_os = "linux"))]
    { let _ = (calls, key); Err("unsupported".into()) }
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
    use livekit::e2ee::{key_provider::{KeyProvider, KeyProviderOptions}, E2eeOptions, EncryptionType};
    use livekit::prelude::*;
    use livekit::PlatformAudio;
    use serde_json::json;
    use std::sync::Arc;
    use tauri::{AppHandle, Manager};

    pub struct Live {
        room: Arc<Room>,
        keys: KeyProvider,
        mic: LocalAudioTrack,
        _audio: PlatformAudio, // keeps the microphone and speaker open
    }

    const MIC: &str = "microphone";
    fn err(e: impl std::fmt::Display) -> String { e.to_string() }

    pub async fn join(app: AppHandle, url: String, token: String, key: String) -> R<()> {
        leave(app.clone()).await;
        let calls = app.state::<Calls>();
        calls.publish(json!({ "status": "connecting" }));
        // Same derivation as livekit-client's ExternalE2EEKeyProvider with a string key: PBKDF2, shared key,
        // no ratcheting, wrong keys never mark the key invalid.
        let opts = KeyProviderOptions { ratchet_window_size: 0, failure_tolerance: -1, ..Default::default() };
        let keys = KeyProvider::with_shared_key(opts, key.into_bytes());
        let audio = PlatformAudio::new().map_err(err)?;
        let mic = LocalAudioTrack::create_audio_track(MIC, audio.rtc_source());
        let mut options = RoomOptions::default();
        options.encryption = Some(E2eeOptions { encryption_type: EncryptionType::Gcm, key_provider: keys.clone() });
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
        room.e2ee_manager().set_enabled(true);
        let room = Arc::new(room);
        calls.0.lock().unwrap().live = Some(Live { room: room.clone(), keys, mic, _audio: audio });
        calls.publish(snapshot(&room));
        tauri::async_runtime::spawn(async move {
            while let Some(e) = events.recv().await {
                let calls = app.state::<Calls>();
                if let RoomEvent::Disconnected { reason } = e {
                    let mut s = calls.0.lock().unwrap();
                    if s.live.as_ref().is_some_and(|l| Arc::ptr_eq(&l.room, &room)) {
                        s.live = None;
                    }
                    drop(s);
                    calls.publish(json!({ "status": "ended", "reason": format!("{reason:?}") }));
                    break;
                }
                calls.publish(snapshot(&room));
            }
        });
        Ok(())
    }

    /// What the call page draws: everyone with name, attributes, speaking and microphone state, me first.
    fn snapshot(room: &Room) -> serde_json::Value {
        let me = room.local_participant();
        let mic_on = |pubs: Vec<(TrackSource, bool)>| pubs.iter().any(|(s, muted)| *s == TrackSource::Microphone && !muted);
        let mut people = vec![json!({
            "identity": me.identity().to_string(), "name": me.name(), "attributes": me.attributes(), "speaking": me.is_speaking(),
            "mic": mic_on(me.track_publications().values().map(|p| (p.source(), p.is_muted())).collect()),
        })];
        let mut others: Vec<_> = room.remote_participants().into_values().collect();
        others.sort_by_key(|p| p.identity().to_string());
        people.extend(others.iter().map(|p| json!({
            "identity": p.identity().to_string(), "name": p.name(), "attributes": p.attributes(), "speaking": p.is_speaking(),
            "mic": mic_on(p.track_publications().values().map(|p| (p.source(), p.is_muted())).collect()),
        })));
        json!({ "status": "live", "people": people })
    }

    fn live<T>(calls: &Calls, f: impl FnOnce(&Live) -> T) -> R<T> {
        calls.0.lock().unwrap().live.as_ref().map(f).ok_or_else(|| "no call".to_string())
    }

    pub fn mic(calls: &Calls, on: bool) -> R<()> {
        let room = live(calls, |l| { if on { l.mic.unmute() } else { l.mic.mute() }; l.room.clone() })?;
        calls.publish(snapshot(&room));
        Ok(())
    }

    pub async fn attrs(app: AppHandle, attrs: std::collections::HashMap<String, String>) -> R<()> {
        let room = live(&app.state::<Calls>(), |l| l.room.clone())?;
        room.local_participant().set_attributes(attrs).await.map_err(err)
    }

    pub fn key(calls: &Calls, key: String) -> R<()> {
        live(calls, |l| { l.keys.set_shared_key(key.into_bytes(), 0); })
    }

    pub async fn leave(app: AppHandle) {
        let live = app.state::<Calls>().0.lock().unwrap().live.take();
        if let Some(l) = live {
            let _ = l.room.close().await;
        }
    }
}
