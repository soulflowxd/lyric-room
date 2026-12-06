//! Reads "now playing" from the Spotify desktop app, so no Spotify login or
//! developer app is needed.
//!
//! - Windows: the system media session (the same source as the volume flyout).
//! - macOS: Spotify's AppleScript interface via `osascript`, only while Spotify is
//!   already running (we never launch it). The first query triggers the macOS
//!   Automation permission prompt ("Lyric Room wants to control Spotify").

use serde::Serialize;
use std::sync::Mutex;
use tauri::AppHandle;
#[cfg(not(target_os = "macos"))]
use tauri::{Emitter, Manager};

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
    #[cfg(target_os = "macos")]
    mac::spawn(app);

    #[cfg(not(target_os = "macos"))]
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

/// Replies from the AppleScript query are fields joined by U+001F (unit separator).
const FIELD_SEP: char = '\u{1f}';

/// Parses one reply of the macOS Spotify query. `sampled_at_ms` is when it was taken.
/// Returns the track and its artwork URL (if any), or None when nothing is loaded.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn parse_spotify_reply(out: &str, sampled_at_ms: i64) -> Option<(NowPlaying, Option<String>)> {
    let out = out.trim_end_matches(['\r', '\n']);
    let f: Vec<&str> = out.split(FIELD_SEP).collect();
    if f.len() < 7 {
        return None;
    }
    let clean = |v: &str| {
        let v = v.trim();
        if v == "missing value" { String::new() } else { v.chars().filter(|c| !c.is_control()).take(500).collect() }
    };
    let state = f[0].trim();
    let title = clean(f[1]);
    if title.is_empty() || !matches!(state, "playing" | "paused") {
        return None;
    }
    // Numbers come back as integers (ms); parse as float to tolerate "2.3E+5"-style output.
    let num = |v: &str| v.trim().parse::<f64>().ok().filter(|n| n.is_finite() && *n >= 0.0).map(|n| n as i64);
    let duration_ms = num(f[4]).unwrap_or(0);
    let mut position_ms = num(f[5]).unwrap_or(0);
    if duration_ms > 0 {
        position_ms = position_ms.min(duration_ms);
    }
    let art = clean(f[6]);
    let np = NowPlaying {
        source_app: "Spotify".into(),
        is_spotify: true,
        title,
        artist: clean(f[2]),
        album: clean(f[3]),
        duration_ms,
        position_ms,
        updated_at_ms: sampled_at_ms,
        playing: state == "playing",
    };
    Some((np, (!art.is_empty()).then_some(art)))
}

/// Cover art must be HTTPS on Spotify's image CDN (same rule as spotify.rs).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn valid_art_url(s: &str) -> bool {
    let Ok(u) = reqwest::Url::parse(s) else { return false };
    if u.scheme() != "https" || u.port().is_some() || !u.username().is_empty() || u.password().is_some() {
        return false;
    }
    let Some(host) = u.host_str() else { return false };
    host == "i.scdn.co" || host.ends_with(".scdn.co") || host.ends_with(".spotifycdn.com")
}

#[cfg(target_os = "macos")]
mod mac {
    use super::{meaningfully_changed, now_ms, parse_spotify_reply, track_key, valid_art_url, Art, MediaState, NowPlaying};
    use base64::Engine;
    use std::process::Command;
    use std::time::Duration;
    use tauri::{AppHandle, Emitter, Manager};

    const POLL: Duration = Duration::from_millis(500);
    const IDLE_POLL: Duration = Duration::from_secs(2);
    /// After an error (e.g. Automation permission denied), wait longer before asking again.
    const BACKOFF: Duration = Duration::from_secs(5);
    const MAX_ART: usize = 4 * 1024 * 1024;

    /// Checking "is running" by bundle id never launches Spotify and needs no Automation permission.
    const IS_RUNNING: &str = r#"application id "com.spotify.client" is running"#;

    const QUERY: &str = r#"
tell application id "com.spotify.client"
  with timeout of 3 seconds
    set d to character id 31
    set st to (player state as string)
    if st is "stopped" then return "stopped"
    set t to current track
    set nm to ""
    set ar to ""
    set al to ""
    set du to 0
    set au to ""
    try
      set nm to (name of t) as string
    end try
    try
      set ar to (artist of t) as string
    end try
    try
      set al to (album of t) as string
    end try
    try
      set du to (duration of t) as integer
    end try
    try
      set au to (artwork url of t) as string
    end try
    set pos to ((player position) * 1000) as integer
    return st & d & nm & d & ar & d & al & d & (du as string) & d & (pos as string) & d & au
  end timeout
end tell
"#;

    enum Poll {
        NotRunning,
        Sample(Option<(NowPlaying, Option<String>)>),
        Failed(String),
    }

    fn osascript(script: &str) -> Result<String, String> {
        use std::io::Read;
        use std::process::Stdio;
        let mut child = Command::new("/usr/bin/osascript")
            .arg("-e")
            .arg(script)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        // Hard limit: a hung osascript (e.g. an unanswered permission prompt) must not stall polling.
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        let status = loop {
            match child.try_wait().map_err(|e| e.to_string())? {
                Some(s) => break s,
                None if std::time::Instant::now() >= deadline => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("osascript timed out".into());
                }
                None => std::thread::sleep(Duration::from_millis(20)),
            }
        };
        let mut stdout = Vec::new();
        let mut stderr = Vec::new();
        if let Some(mut o) = child.stdout.take() {
            let _ = o.read_to_end(&mut stdout);
        }
        if let Some(mut e) = child.stderr.take() {
            let _ = e.read_to_end(&mut stderr);
        }
        let out = std::process::Output { status, stdout, stderr };
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).into_owned())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    }

    fn poll() -> Poll {
        match osascript(IS_RUNNING) {
            Ok(v) if v.trim() == "true" => {}
            Ok(_) => return Poll::NotRunning,
            Err(e) => return Poll::Failed(e),
        }
        let t0 = now_ms();
        match osascript(QUERY) {
            // Stamp the sample halfway through the call, closest to when Spotify answered.
            Ok(out) => Poll::Sample(parse_spotify_reply(&out, (t0 + now_ms()) / 2)),
            Err(e) => Poll::Failed(e),
        }
    }

    fn client() -> Option<reqwest::Client> {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .ok()
    }

    async fn fetch_art(client: &reqwest::Client, url: &str) -> Option<String> {
        if !valid_art_url(url) {
            return None;
        }
        let mut resp = client.get(url).send().await.ok()?;
        if resp.status().as_u16() != 200 || resp.content_length().is_some_and(|n| n > MAX_ART as u64) {
            return None;
        }
        let mime = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|v| v.split(';').next().unwrap_or("").trim().to_ascii_lowercase())
            .unwrap_or_default();
        if !matches!(mime.as_str(), "image/jpeg" | "image/png" | "image/webp") {
            return None;
        }
        let mut buf = Vec::new();
        while let Some(chunk) = resp.chunk().await.ok()? {
            if buf.len() + chunk.len() > MAX_ART {
                return None;
            }
            buf.extend_from_slice(&chunk);
        }
        if buf.is_empty() {
            return None;
        }
        let b64 = base64::engine::general_purpose::STANDARD.encode(&buf);
        Some(format!("data:{mime};base64,{b64}"))
    }

    fn publish(app: &AppHandle, next: Option<NowPlaying>) {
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
            let _ = app.emit("now-playing", next);
        }
    }

    pub fn spawn(app: AppHandle) {
        std::thread::spawn(move || {
            let http = client();
            let mut art_key = String::new();
            let mut art_tries = 0u32;
            let mut warned = false;
            loop {
                let wait = match poll() {
                    Poll::NotRunning => {
                        publish(&app, None);
                        // Spotify closed: check less often to save battery.
                        IDLE_POLL
                    }
                    Poll::Sample(sample) => {
                        warned = false;
                        publish(&app, sample.as_ref().map(|(np, _)| np.clone()));
                        if let Some((np, Some(url))) = &sample {
                            let key = track_key(np);
                            if key != art_key {
                                art_key = key.clone();
                                art_tries = 0;
                            }
                            let state = app.state::<MediaState>();
                            let have = state.art.lock().unwrap().as_ref().is_some_and(|a| a.key == key);
                            if !have && art_tries < 5 {
                                art_tries += 1;
                                let got = http
                                    .as_ref()
                                    .and_then(|c| tauri::async_runtime::block_on(fetch_art(c, url)));
                                if let Some(data_url) = got {
                                    let art = Art { key, data_url };
                                    *state.art.lock().unwrap() = Some(art.clone());
                                    let _ = app.emit("now-playing-art", art);
                                }
                            }
                        }
                        POLL
                    }
                    Poll::Failed(e) => {
                        // -1743: the user declined Automation access to Spotify (System Settings →
                        // Privacy & Security → Automation). Keep trying slowly in case they allow it.
                        if !warned {
                            log::warn!("reading Spotify via AppleScript failed: {e}");
                            warned = true;
                        }
                        publish(&app, None);
                        BACKOFF
                    }
                };
                std::thread::sleep(wait);
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(fields: &[&str]) -> String {
        let mut s = fields.join("\u{1f}");
        s.push('\n');
        s
    }

    #[test]
    fn parses_spotify_reply() {
        let out = reply(&["playing", "Song", "Artist", "Album", "215000", "61234", "https://i.scdn.co/image/abc"]);
        let (np, art) = parse_spotify_reply(&out, 1000).expect("track");
        assert_eq!(np.title, "Song");
        assert_eq!(np.artist, "Artist");
        assert_eq!(np.album, "Album");
        assert_eq!(np.duration_ms, 215_000);
        assert_eq!(np.position_ms, 61_234);
        assert_eq!(np.updated_at_ms, 1000);
        assert!(np.playing && np.is_spotify);
        assert_eq!(art.as_deref(), Some("https://i.scdn.co/image/abc"));
    }

    #[test]
    fn spotify_reply_edge_cases() {
        assert!(parse_spotify_reply("stopped\n", 0).is_none());
        assert!(parse_spotify_reply("", 0).is_none());
        assert!(parse_spotify_reply(&reply(&["paused", "", "A", "B", "1", "0", ""]), 0).is_none());
        let (np, art) = parse_spotify_reply(&reply(&["paused", "T", "A", "missing value", "1000", "5000", "missing value"]), 0).unwrap();
        assert!(!np.playing);
        assert_eq!(np.album, "");
        assert_eq!(np.position_ms, 1000, "position is clamped to the duration");
        assert!(art.is_none());
    }

    #[test]
    fn art_url_allowlist() {
        assert!(valid_art_url("https://i.scdn.co/image/ab67616d0000b273"));
        assert!(valid_art_url("https://image-cdn-ak.spotifycdn.com/image/x"));
        assert!(!valid_art_url("http://i.scdn.co/image/x"));
        assert!(!valid_art_url("https://evil.example/i.scdn.co"));
        assert!(!valid_art_url("https://i.scdn.co.evil.example/x"));
        assert!(!valid_art_url("https://i.scdn.co:8443/x"));
    }
}
