//! Reads "now playing" from the Spotify desktop app, so no Spotify login or
//! developer app is needed.
//!
//! - Windows: the system media session (the same source as the volume flyout).
//! - macOS: Spotify's AppleScript interface via `osascript`, only while Spotify is
//!   already running (we never launch it). The first query triggers the macOS
//!   Automation permission prompt ("Lyric Room wants to control Spotify").

use crate::control::{self, Action, Command, Pending};
use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

/// Which transport controls the player accepts right now.
#[derive(Serialize, Clone, Copy, PartialEq, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Controls {
    pub play_pause: bool,
    pub next: bool,
    pub previous: bool,
    pub seek: bool,
}

impl Controls {
    pub const ALL: Controls = Controls { play_pause: true, next: true, previous: true, seek: true };

    fn allows(&self, cmd: Command) -> bool {
        match cmd {
            Command::Toggle => self.play_pause,
            Command::Next => self.next,
            Command::Previous => self.previous,
            Command::Seek(_) => self.seek,
        }
    }
}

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
    pub controls: Controls,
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
    /// Set after a command until the player reports its effect (see `control::Pending`).
    pending: Mutex<Option<Pending>>,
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

/// How far a sample may sit from the UI's extrapolation before we send it. Small enough that
/// lyrics stay on the beat; the UI glides small corrections instead of jumping.
const DRIFT_MS: i64 = 150;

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
                || a.controls != b.controls
            {
                return true;
            }
            let expected = if a.playing {
                a.position_ms + (b.updated_at_ms - a.updated_at_ms)
            } else {
                a.position_ms
            };
            (b.position_ms - expected).abs() > DRIFT_MS
        }
        _ => true,
    }
}

/// Stores a new sample and tells the windows if it differs from what they extrapolate.
/// Right after a command, samples that still show the old state are held back (see
/// `control::Pending`), so the UI doesn't bounce back while the player catches up.
fn publish(app: &AppHandle, next: Option<NowPlaying>) {
    let state = app.state::<MediaState>();
    // The first real sample after a command replaces our guess outright: the guess was stamped
    // when the command was sent, and the player may have taken a moment to act on it.
    // Lock order everywhere: pending, then now. Holding pending throughout means a prediction
    // published meanwhile can't be overwritten by this (older) sample.
    let mut pending = state.pending.lock().unwrap();
    let mut cur = state.now.lock().unwrap();
    let resolved = match *pending {
        Some(p) => {
            let met = next.as_ref().is_some_and(|n| {
                // A different track (the song ended mid-seek, say) settles the command too.
                p.met(n.playing, n.position_ms, n.updated_at_ms)
                    || cur.as_ref().is_some_and(|c| track_key(c) != track_key(n))
            });
            if !met && !p.expired(std::time::Instant::now()) {
                return;
            }
            *pending = None;
            true
        }
        None => false,
    };
    let changed = resolved || meaningfully_changed(&cur, &next);
    if changed {
        *cur = next.clone();
    }
    drop(cur);
    drop(pending);
    if changed {
        let _ = app.emit("now-playing", next);
    }
}

/// Sets the state the UI should show right away after a command, and holds back stale
/// samples until the player agrees (or `control::PENDING_FOR` passes).
#[cfg_attr(not(windows), allow(dead_code))]
fn publish_predicted(app: &AppHandle, predicted: NowPlaying, pending: Pending) {
    let state = app.state::<MediaState>();
    let mut p = state.pending.lock().unwrap();
    *p = Some(pending);
    *state.now.lock().unwrap() = Some(predicted.clone());
    drop(p);
    let _ = app.emit("now-playing", Some(predicted));
}

/// Play/pause, next, previous or seek on this computer's Spotify app.
pub async fn control(app: &AppHandle, action: Action, position_ms: Option<u64>) -> Result<(), String> {
    let cur = app.state::<MediaState>().now.lock().unwrap().clone();
    let Some(cur) = cur.filter(|n| n.is_spotify) else {
        return Err("Spotify isn't open on this computer.".into());
    };
    let cmd = control::validate(action, position_ms, cur.duration_ms)?;
    if !cur.controls.allows(cmd) {
        return Err(match cmd {
            Command::Seek(_) => "Spotify doesn't allow seeking from other apps right now.",
            _ => "Spotify doesn't allow that right now.",
        }
        .into());
    }
    // Stamp the prediction with when the command went out, not when it returned: run_local
    // waits for the player before reading back, and that wait would otherwise put us behind.
    let sent_at = now_ms();
    let fresh = tauri::async_runtime::spawn_blocking(move || run_local(cmd))
        .await
        .map_err(|_| "Couldn't control Spotify.".to_string())??;
    after_command(app, &cur, cmd, fresh, sent_at);
    Ok(())
}

/// Publishes the result of a command at once instead of waiting for the next poll.
fn after_command(app: &AppHandle, before: &NowPlaying, cmd: Command, fresh: Option<NowPlaying>, sent_at: i64) {
    let now = sent_at;
    let pos_now = if before.playing { before.position_ms + (now - before.updated_at_ms).max(0) } else { before.position_ms };
    let expect = match cmd {
        Command::Toggle => Some(Pending::new(Some(!before.playing), None, !before.playing, now)),
        Command::Seek(ms) => Some(Pending::new(None, Some(ms as i64), before.playing, now)),
        // The next track isn't known in advance: show whatever the player says.
        Command::Next | Command::Previous => None,
    };
    match (expect, fresh) {
        (Some(p), Some(f)) if !p.met(f.playing, f.position_ms, f.updated_at_ms) => {
            let mut predicted = before.clone();
            predicted.updated_at_ms = now;
            match cmd {
                Command::Toggle => {
                    predicted.playing = !before.playing;
                    predicted.position_ms = pos_now;
                }
                Command::Seek(ms) => predicted.position_ms = ms as i64,
                _ => {}
            }
            publish_predicted(app, predicted, p);
        }
        (_, Some(f)) => {
            *app.state::<MediaState>().pending.lock().unwrap() = None;
            publish(app, Some(f));
        }
        (_, None) => {}
    }
}

#[cfg(windows)]
fn run_local(cmd: Command) -> Result<Option<NowPlaying>, String> {
    win::command(cmd).map_err(|e| {
        log::warn!("media command failed: {e}");
        "Couldn't control Spotify.".to_string()
    })?
}

#[cfg(target_os = "macos")]
fn run_local(cmd: Command) -> Result<Option<NowPlaying>, String> {
    mac::command(cmd)
}

#[cfg(not(any(windows, target_os = "macos")))]
fn run_local(_cmd: Command) -> Result<Option<NowPlaying>, String> {
    Err("Playback controls aren't supported on this system.".into())
}

/// Reads (`set` = None) or sets the Spotify app's own volume on this computer, 0–100.
pub async fn volume(set: Option<u8>) -> Result<u8, String> {
    tauri::async_runtime::spawn_blocking(move || run_volume(set))
        .await
        .map_err(|_| "Couldn't reach Spotify.".to_string())?
}

/// Spotify hasn't opened an audio stream yet (it does on first playback after launch).
#[cfg_attr(not(windows), allow(dead_code))]
const NO_AUDIO_SESSION: &str = "Spotify isn't playing sound on this computer yet. Start a song first.";

#[cfg(windows)]
fn run_volume(set: Option<u8>) -> Result<u8, String> {
    win::volume(set).map_err(|e| {
        log::warn!("Spotify volume failed: {e}");
        "Couldn't change Spotify's volume.".to_string()
    })?
}

#[cfg(target_os = "macos")]
fn run_volume(set: Option<u8>) -> Result<u8, String> {
    mac::volume(set)
}

#[cfg(not(any(windows, target_os = "macos")))]
fn run_volume(_set: Option<u8>) -> Result<u8, String> {
    Err("Volume control isn't supported on this system.".into())
}

/// True for a full image path (or bare file name) of the Spotify desktop app's executable.
#[cfg_attr(not(windows), allow(dead_code))]
fn exe_is_spotify(path: &str) -> bool {
    let name = path.rsplit(['\\', '/']).next().unwrap_or("");
    name.eq_ignore_ascii_case("spotify.exe")
}

/// AppleScript that sets Spotify's volume. Only a validated whole percent goes into the script.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn mac_volume_script(percent: u8) -> Option<String> {
    (percent <= 100).then(|| format!("tell application id \"com.spotify.client\" to set sound volume to {percent}"))
}

/// Parses AppleScript's `sound volume` reply (an integer 0–100).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn parse_mac_volume(out: &str) -> Option<u8> {
    out.trim().parse::<u8>().ok().filter(|v| *v <= 100)
}

/// AppleScript that seeks Spotify. Only a validated, finite, non-negative number is ever
/// put into the script; everything else is fixed text.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn mac_seek_script(seconds: f64) -> Option<String> {
    (seconds.is_finite() && seconds >= 0.0 && seconds <= 86_400.0)
        .then(|| format!("tell application id \"com.spotify.client\" to set player position to {seconds:.3}"))
}

#[cfg(windows)]
mod win {
    use super::{now_ms, Command, Controls, NowPlaying};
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
        let info = s.GetPlaybackInfo()?;
        let playing = info.PlaybackStatus()? == Status::Playing;
        let controls = match info.Controls() {
            Ok(c) => Controls {
                play_pause: c.IsPlayPauseToggleEnabled().unwrap_or(false)
                    || c.IsPlayEnabled().unwrap_or(false)
                    || c.IsPauseEnabled().unwrap_or(false),
                next: c.IsNextEnabled().unwrap_or(false),
                previous: c.IsPreviousEnabled().unwrap_or(false),
                seek: c.IsPlaybackPositionEnabled().unwrap_or(false),
            },
            Err(_) => Controls::default(),
        };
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
            controls,
        };
        Ok(Some((np, s)))
    }

    /// Sends one command to Spotify's media session, then reads a fresh sample.
    pub fn command(cmd: Command) -> windows::core::Result<Result<Option<NowPlaying>, String>> {
        // A worker thread of the async runtime: join the multithreaded apartment (no-op if already in it).
        unsafe {
            use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
            let _ = RoInitialize(RO_INIT_MULTITHREADED);
        }
        let Some(m) = manager() else { return Ok(Err("Couldn't reach the system media controls.".into())) };
        let Some(s) = pick_session(&m) else { return Ok(Err("Spotify isn't open on this computer.".into())) };
        let accepted = match cmd {
            Command::Toggle => s.TryTogglePlayPauseAsync()?.get()?,
            Command::Next => s.TrySkipNextAsync()?.get()?,
            Command::Previous => s.TrySkipPreviousAsync()?.get()?,
            Command::Seek(ms) => {
                // Timeline positions are absolute 100 ns ticks; ours are relative to the start.
                let start = s.GetTimelineProperties()?.StartTime()?.Duration;
                let ticks = (ms as i64).saturating_mul(10_000).saturating_add(start);
                s.TryChangePlaybackPositionAsync(ticks)?.get()?
            }
        };
        if !accepted {
            return Ok(Err("Spotify didn't accept the command.".into()));
        }
        // Give Spotify a moment to update its session before sampling it.
        std::thread::sleep(std::time::Duration::from_millis(150));
        Ok(Ok(read(&m)?.map(|(np, _)| np)))
    }

    /// The Spotify app's audio sessions (one per output device it has played to), via Core
    /// Audio. Each session's `ISimpleAudioVolume` is the per-app level shown in the Volume
    /// Mixer, independent of the system master volume.
    fn spotify_sessions() -> windows::core::Result<Vec<windows::Win32::Media::Audio::ISimpleAudioVolume>> {
        use windows::Win32::Media::Audio::{
            eRender, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator, ISimpleAudioVolume,
            MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
        };
        use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};
        let mut out = Vec::new();
        let mut known: std::collections::HashMap<u32, bool> = std::collections::HashMap::new();
        unsafe {
            let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let endpoints = devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
            for i in 0..endpoints.GetCount()? {
                let Ok(device) = endpoints.Item(i) else { continue };
                let Ok(manager) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else { continue };
                let Ok(sessions) = manager.GetSessionEnumerator() else { continue };
                for j in 0..sessions.GetCount().unwrap_or(0) {
                    let Ok(session) = sessions.GetSession(j) else { continue };
                    let Ok(pid) = session.cast::<IAudioSessionControl2>().and_then(|c| c.GetProcessId()) else {
                        continue;
                    };
                    let spotify = *known.entry(pid).or_insert_with(|| is_spotify_process(pid));
                    if spotify {
                        if let Ok(v) = session.cast::<ISimpleAudioVolume>() {
                            out.push(v);
                        }
                    }
                }
            }
        }
        Ok(out)
    }

    fn is_spotify_process(pid: u32) -> bool {
        use windows::core::PWSTR;
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::Threading::{
            OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        // 0 is the system-sounds session.
        if pid == 0 {
            return false;
        }
        unsafe {
            let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return false };
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
            let _ = CloseHandle(handle);
            ok && super::exe_is_spotify(&String::from_utf16_lossy(&buf[..(len as usize).min(buf.len())]))
        }
    }

    /// Reads or sets Spotify's per-app volume. Setting a level above 0 also unmutes it, so a
    /// session muted in the Volume Mixer doesn't silently swallow the change.
    pub fn volume(set: Option<u8>) -> windows::core::Result<Result<u8, String>> {
        unsafe {
            use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
            // Worker thread of the async runtime: join the multithreaded apartment (no-op if already in it).
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        let sessions = spotify_sessions()?;
        if sessions.is_empty() {
            return Ok(Err(super::NO_AUDIO_SESSION.into()));
        }
        unsafe {
            if let Some(percent) = set {
                let level = f32::from(percent) / 100.0;
                for v in &sessions {
                    v.SetMasterVolume(level, std::ptr::null())?;
                    if percent > 0 && v.GetMute()?.as_bool() {
                        v.SetMute(false, std::ptr::null())?;
                    }
                }
                return Ok(Ok(percent));
            }
            // Several sessions (e.g. after switching speakers): report the loudest one.
            let mut best = 0u8;
            for v in &sessions {
                let level = if v.GetMute()?.as_bool() { 0.0 } else { v.GetMasterVolume()? };
                best = best.max((level * 100.0).round().clamp(0.0, 100.0) as u8);
            }
            Ok(Ok(best))
        }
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

            publish(&app, sample.as_ref().map(|(np, _)| np.clone()));
            #[cfg(windows)]
            let state = app.state::<MediaState>();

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
        // Spotify's AppleScript dictionary supports all of them.
        controls: Controls::ALL,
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
    use super::{
        mac_seek_script, mac_volume_script, now_ms, parse_mac_volume, parse_spotify_reply, publish, track_key,
        valid_art_url, Art, Command, MediaState, NowPlaying,
    };
    use base64::Engine;
    // `Command` is our playback command (control.rs); the process builder gets another name.
    use std::process::Command as Process;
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
        let mut child = Process::new("/usr/bin/osascript")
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

    const PLAYPAUSE: &str = r#"tell application id "com.spotify.client" to playpause"#;
    const NEXT: &str = r#"tell application id "com.spotify.client" to next track"#;
    const PREVIOUS: &str = r#"tell application id "com.spotify.client" to previous track"#;

    /// Sends one command to Spotify (only if it's already running), then reads a fresh sample.
    pub fn command(cmd: Command) -> Result<Option<NowPlaying>, String> {
        match osascript(IS_RUNNING) {
            Ok(v) if v.trim() == "true" => {}
            Ok(_) => return Err("Spotify isn't open on this computer.".into()),
            Err(_) => return Err("Couldn't reach Spotify.".into()),
        }
        let seek;
        let script = match cmd {
            Command::Toggle => PLAYPAUSE,
            Command::Next => NEXT,
            Command::Previous => PREVIOUS,
            Command::Seek(ms) => {
                seek = mac_seek_script(ms as f64 / 1000.0).ok_or("That position isn't valid.")?;
                seek.as_str()
            }
        };
        osascript(script).map_err(|e| {
            log::warn!("Spotify AppleScript command failed: {e}");
            "Couldn't control Spotify. Check System Settings → Privacy & Security → Automation.".to_string()
        })?;
        // AppleScript commands are synchronous, so this sample already shows the result.
        match poll() {
            Poll::Sample(s) => Ok(s.map(|(np, _)| np)),
            _ => Ok(None),
        }
    }

    const GET_VOLUME: &str = r#"tell application id "com.spotify.client" to get sound volume"#;

    /// Reads or sets Spotify's own `sound volume` (only if it's already running).
    pub fn volume(set: Option<u8>) -> Result<u8, String> {
        match osascript(IS_RUNNING) {
            Ok(v) if v.trim() == "true" => {}
            Ok(_) => return Err("Spotify isn't open on this computer.".into()),
            Err(_) => return Err("Couldn't reach Spotify.".into()),
        }
        let automation = |e: String| {
            log::warn!("Spotify AppleScript volume failed: {e}");
            "Couldn't reach Spotify. Check System Settings → Privacy & Security → Automation.".to_string()
        };
        if let Some(percent) = set {
            let script = mac_volume_script(percent).ok_or("That volume isn't valid.")?;
            osascript(&script).map_err(automation)?;
            // Spotify often reads back one less than it was given; report what was asked for.
            return Ok(percent);
        }
        let out = osascript(GET_VOLUME).map_err(automation)?;
        parse_mac_volume(&out).ok_or_else(|| "Spotify didn't report its volume.".to_string())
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
    fn volume_helpers() {
        assert!(exe_is_spotify(r"C:\Users\a\AppData\Roaming\Spotify\Spotify.exe"));
        assert!(exe_is_spotify(r"C:\Program Files\WindowsApps\SpotifyAB.SpotifyMusic_1.2_x64__zpdnekdrzrea0\Spotify.exe"));
        assert!(exe_is_spotify("SPOTIFY.EXE"));
        assert!(!exe_is_spotify(r"C:\Spotify\SpotifyWidgetProvider.exe"));
        assert!(!exe_is_spotify(r"C:\Program Files\Google\Chrome\chrome.exe"));
        assert!(!exe_is_spotify(""));
        assert_eq!(
            mac_volume_script(40).as_deref(),
            Some("tell application id \"com.spotify.client\" to set sound volume to 40")
        );
        assert!(mac_volume_script(101).is_none());
        assert_eq!(parse_mac_volume("73\n"), Some(73));
        assert_eq!(parse_mac_volume("0"), Some(0));
        assert_eq!(parse_mac_volume("101"), None);
        assert_eq!(parse_mac_volume("missing value"), None);
    }

    /// Reads (never changes) the real Spotify app's volume. Needs Spotify open and having
    /// played something: `cargo test -- --ignored reads_local_spotify_volume --nocapture`.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn reads_local_spotify_volume() {
        let v = win::volume(None).expect("Core Audio call failed");
        println!("Spotify volume: {v:?}");
        assert!(v.is_ok_and(|p| p <= 100));
    }

    #[test]
    fn mac_seek_script_only_takes_finite_seconds() {
        assert_eq!(
            mac_seek_script(61.2345).as_deref(),
            Some(r#"tell application id "com.spotify.client" to set player position to 61.234"#)
        );
        assert!(mac_seek_script(0.0).is_some());
        assert!(mac_seek_script(f64::NAN).is_none());
        assert!(mac_seek_script(f64::INFINITY).is_none());
        assert!(mac_seek_script(-1.0).is_none());
        assert!(mac_seek_script(1e300).is_none());
    }

    #[test]
    fn controls_gate_commands() {
        let c = Controls { play_pause: true, next: true, previous: true, seek: false };
        assert!(c.allows(Command::Toggle));
        assert!(!c.allows(Command::Seek(0)));
        assert!(Controls::ALL.allows(Command::Seek(0)));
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
