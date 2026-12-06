//! Reads "now playing" from the Windows media session (the same source as the
//! volume flyout), so no Spotify login or developer app is needed.

use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Serialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    pub source_app: String,
    pub is_spotify: bool,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_ms: i64,
    /// Position at `updated_at_ms`. The UI extrapolates while `playing`.
    pub position_ms: i64,
    /// Unix ms when `position_ms` was sampled by the player.
    pub updated_at_ms: i64,
    pub playing: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Art {
    /// "title\u{1f}artist" of the track this art belongs to.
    pub key: String,
    pub data_url: String,
}

#[derive(Default)]
pub struct MediaState {
    pub now: Mutex<Option<NowPlaying>>,
    pub art: Mutex<Option<Art>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    now: Option<NowPlaying>,
    art: Option<Art>,
}

#[tauri::command]
pub fn get_now_playing(state: tauri::State<'_, MediaState>) -> Snapshot {
    Snapshot {
        now: state.now.lock().unwrap().clone(),
        art: state.art.lock().unwrap().clone(),
    }
}

pub fn track_key(np: &NowPlaying) -> String {
    track_key_of(&np.title, &np.artist)
}

/// Same key the UI uses to match art to a track (and for per-song timing offsets).
pub fn track_key_of(title: &str, artist: &str) -> String {
    format!("{title}\u{1f}{artist}")
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// True when the new sample differs from what the UI would already extrapolate.
fn meaningfully_changed(prev: &Option<NowPlaying>, next: &Option<NowPlaying>) -> bool {
    match (prev, next) {
        (None, None) => false,
        (Some(a), Some(b)) => {
            if a.title != b.title
                || a.artist != b.artist
                || a.album != b.album
                || a.playing != b.playing
                || a.duration_ms != b.duration_ms
                || a.source_app != b.source_app
            {
                return true;
            }
            let expected = if a.playing {
                a.position_ms + (b.updated_at_ms - a.updated_at_ms)
            } else {
                a.position_ms
            };
            (b.position_ms - expected).abs() > 400
        }
        _ => true,
    }
}

#[cfg(windows)]
mod win {
    use super::{now_ms, NowPlaying};
    use base64::Engine;
    use windows::core::Interface;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session,
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };
    use windows::Storage::Streams::{DataReader, IInputStream};

    /// FILETIME epoch (1601) to Unix epoch, in 100ns ticks.
    const EPOCH_DIFF_TICKS: i64 = 116_444_736_000_000_000;

    pub fn manager() -> Option<Manager> {
        Manager::RequestAsync().and_then(|op| op.get()).ok()
    }

    /// Spotify only. Browsers, video players etc. also publish media sessions
    /// (e.g. a show playing in Chrome), and we never want lyrics for those.
    fn pick_session(m: &Manager) -> Option<Session> {
        if let Ok(list) = m.GetSessions() {
            let n = list.Size().unwrap_or(0);
            for i in 0..n {
                if let Ok(s) = list.GetAt(i) {
                    let id = s.SourceAppUserModelId().map(|h| h.to_string()).unwrap_or_default();
                    if id.to_lowercase().contains("spotify") {
                        return Some(s);
                    }
                }
            }
        }
        None
    }

    pub fn read(m: &Manager) -> windows::core::Result<Option<(NowPlaying, Session)>> {
        let Some(s) = pick_session(m) else { return Ok(None) };
        let source_app = s.SourceAppUserModelId()?.to_string();
        let props = s.TryGetMediaPropertiesAsync()?.get()?;
        let title = props.Title()?.to_string();
        if title.trim().is_empty() {
            return Ok(None);
        }
        let tl = s.GetTimelineProperties()?;
        let start = tl.StartTime()?.Duration / 10_000;
        let end = tl.EndTime()?.Duration / 10_000;
        let position_ms = tl.Position()?.Duration / 10_000 - start;
        let last = tl.LastUpdatedTime()?.UniversalTime;
        let updated_at_ms = if last > EPOCH_DIFF_TICKS { (last - EPOCH_DIFF_TICKS) / 10_000 } else { now_ms() };
        let playing = s.GetPlaybackInfo()?.PlaybackStatus()? == Status::Playing;
        let np = NowPlaying {
            is_spotify: source_app.to_lowercase().contains("spotify"),
            source_app,
            title,
            artist: props.Artist()?.to_string(),
            album: props.AlbumTitle()?.to_string(),
            duration_ms: (end - start).max(0),
            position_ms: position_ms.max(0),
            updated_at_ms,
            playing,
        };
        Ok(Some((np, s)))
    }

    /// Album art thumbnail as (data: URL, content hash). Capped at 4 MB.
    pub fn art(s: &Session) -> windows::core::Result<Option<(String, u64)>> {
        let props = s.TryGetMediaPropertiesAsync()?.get()?;
        let Ok(thumb) = props.Thumbnail() else { return Ok(None) };
        let stream = thumb.OpenReadAsync()?.get()?;
        let size = stream.Size()?;
        if size == 0 || size > 4 * 1024 * 1024 {
            return Ok(None);
        }
        let mime = stream.ContentType().map(|h| h.to_string()).unwrap_or_default();
        let mime = if mime.starts_with("image/") { mime } else { "image/jpeg".into() };
        let input: IInputStream = stream.cast()?;
        let reader = DataReader::CreateDataReader(&input)?;
        let loaded = reader.LoadAsync(size as u32)?.get()?;
        let mut buf = vec![0u8; loaded as usize];
        reader.ReadBytes(&mut buf)?;
        let hash = {
            use std::hash::{Hash, Hasher};
            let mut h = std::collections::hash_map::DefaultHasher::new();
            buf.hash(&mut h);
            h.finish()
        };
        let b64 = base64::engine::general_purpose::STANDARD.encode(&buf);
        Ok(Some((format!("data:{mime};base64,{b64}"), hash)))
    }
}

pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || {
        #[cfg(windows)]
        unsafe {
            use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
            let _ = RoInitialize(RO_INIT_MULTITHREADED);
        }

        #[cfg(windows)]
        let mut mgr = None;
        let mut art_key = String::new();
        let mut art_tries = 0u32;
        // Hash of the cover we last published, and of the previous track's cover. Spotify
        // switches the title before the thumbnail, so right after a track change the
        // "new" art is often still the old one; we retry until it changes.
        let mut art_hash: Option<u64> = None;
        let mut stale_hash: Option<u64> = None;

        loop {
            #[cfg(windows)]
            let sample = {
                if mgr.is_none() {
                    mgr = win::manager();
                }
                match mgr.as_ref().map(win::read) {
                    Some(Ok(v)) => v,
                    Some(Err(e)) => {
                        log::debug!("media read failed: {e}");
                        // The media service may have restarted: rebuild the manager next round.
                        mgr = None;
                        None
                    }
                    None => None,
                }
            };
            #[cfg(not(windows))]
            let sample: Option<(NowPlaying, ())> = None;

            let next = sample.as_ref().map(|(np, _)| np.clone());
            let state = app.state::<MediaState>();
            let changed = {
                let mut cur = state.now.lock().unwrap();
                let changed = meaningfully_changed(&cur, &next);
                if changed {
                    *cur = next.clone();
                }
                changed
            };
            if changed {
                let _ = app.emit("now-playing", next.clone());
            }

            // Album art: fetch on track change; retry a few times because players publish it late.
            #[cfg(windows)]
            if let Some((np, session)) = &sample {
                let key = track_key(np);
                if key != art_key {
                    art_key = key.clone();
                    art_tries = 0;
                    stale_hash = art_hash;
                }
                let have = state.art.lock().unwrap().as_ref().is_some_and(|a| a.key == key);
                if !have && art_tries < 10 {
                    art_tries += 1;
                    if let Ok(Some((data_url, hash))) = win::art(session) {
                        // Same bytes as the previous track: probably not updated yet. Accept it only
                        // after several tries (consecutive tracks from one album share a cover).
                        if Some(hash) != stale_hash || art_tries >= 6 {
                            art_hash = Some(hash);
                            let art = Art { key, data_url };
                            *state.art.lock().unwrap() = Some(art.clone());
                            let _ = app.emit("now-playing-art", art);
                        }
                    }
                }
            }

            std::thread::sleep(std::time::Duration::from_millis(350));
        }
    });
}
