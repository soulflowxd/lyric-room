//! Playback controls (play/pause, next, previous, seek, volume) for whichever source the
//! window is showing: this computer's Spotify app (`media.rs`) or Spotify on another device
//! through the Web API (`spotify.rs`). The demo track is driven entirely in the webview.
//!
//! Volume is always Spotify's own level, never the system's master volume.

use serde::Deserialize;
use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::AppHandle;

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Target {
    Local,
    Remote,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Toggle,
    Next,
    Previous,
    Seek,
}

/// A validated command.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Command {
    Toggle,
    Next,
    Previous,
    /// Position in ms from the start of the track.
    Seek(u64),
}

/// Seeking may overshoot the reported duration a little (it's rounded, and the UI adds offsets).
pub const SEEK_SLACK_MS: u64 = 5_000;
/// Upper bound when the duration is unknown.
const MAX_POSITION_MS: u64 = 24 * 3600 * 1000;

/// Checks the action/position pair. `duration_ms` is the current track's length (0 = unknown).
pub fn validate(action: Action, position_ms: Option<u64>, duration_ms: i64) -> Result<Command, String> {
    match action {
        Action::Toggle => Ok(Command::Toggle),
        Action::Next => Ok(Command::Next),
        Action::Previous => Ok(Command::Previous),
        Action::Seek => {
            let pos = position_ms.ok_or("Seek needs a position.")?;
            let max = if duration_ms > 0 { duration_ms as u64 + SEEK_SLACK_MS } else { MAX_POSITION_MS };
            if pos > max {
                return Err("That position is past the end of the song.".into());
            }
            Ok(Command::Seek(pos))
        }
    }
}

/// Checks a volume level (whole percent).
pub fn validate_volume(percent: u8) -> Result<u8, String> {
    if percent > 100 {
        return Err("Volume must be between 0 and 100.".into());
    }
    Ok(percent)
}

/// At most this many playback commands per `RATE_WINDOW`, across all sources.
const RATE_MAX: usize = 5;
/// Volume reads and changes have their own budget: the UI sends at most one change per
/// ~150 ms while dragging (only on release for the Web API), plus the odd read.
const VOLUME_RATE_MAX: usize = 10;
const RATE_WINDOW: Duration = Duration::from_secs(1);

/// Sliding-window limiter: records `now` and returns true if the command may go ahead.
fn rate_allow(log: &mut VecDeque<Instant>, now: Instant, max: usize) -> bool {
    while log.front().is_some_and(|t| now.saturating_duration_since(*t) >= RATE_WINDOW) {
        log.pop_front();
    }
    if log.len() >= max {
        return false;
    }
    log.push_back(now);
    true
}

/// What the player should look like once a command has taken effect. Until then (or until
/// `deadline`), pollers skip samples that still show the old state, so the UI doesn't jump
/// back to where it was while the player catches up.
#[derive(Clone, Copy, Debug)]
pub struct Pending {
    pub deadline: Instant,
    /// Expected play state, if the command changes it.
    pub playing: Option<bool>,
    /// Expected position (ms) at `at_ms` (Unix ms); it advances with time while `advancing`.
    pub position_ms: Option<i64>,
    pub advancing: bool,
    pub at_ms: i64,
}

/// A position within this of the expected one counts as "the seek landed".
const SEEK_MATCH_MS: i64 = 2_000;
/// How long to wait for the player to reflect a command.
pub const PENDING_FOR: Duration = Duration::from_millis(2_500);

impl Pending {
    pub fn new(playing: Option<bool>, position_ms: Option<i64>, advancing: bool, at_ms: i64) -> Self {
        Pending { deadline: Instant::now() + PENDING_FOR, playing, position_ms, advancing, at_ms }
    }

    /// True when a sample (`playing`, `position_ms` at `at_ms`) shows the command took effect.
    pub fn met(&self, playing: bool, position_ms: i64, at_ms: i64) -> bool {
        if self.playing.is_some_and(|p| p != playing) {
            return false;
        }
        match self.position_ms {
            None => true,
            Some(expected) => {
                // Signed: a sample may be stamped before the command was sent.
                let advance = if self.advancing { at_ms - self.at_ms } else { 0 };
                (position_ms - (expected + advance)).abs() <= SEEK_MATCH_MS
            }
        }
    }

    pub fn expired(&self, now: Instant) -> bool {
        now >= self.deadline
    }
}

#[derive(Default)]
pub struct ControlState {
    log: Mutex<VecDeque<Instant>>,
    volume_log: Mutex<VecDeque<Instant>>,
}

/// One command for the window's current source. `source` is the source the window is
/// showing (the same choice as `pickSource` in player.ts).
#[tauri::command]
pub async fn player_control(
    app: AppHandle,
    state: tauri::State<'_, ControlState>,
    source: Target,
    action: Action,
    position_ms: Option<u64>,
) -> Result<(), String> {
    if !rate_allow(&mut state.log.lock().unwrap(), Instant::now(), RATE_MAX) {
        return Err("Too many playback commands. Try again in a moment.".into());
    }
    match source {
        Target::Local => crate::media::control(&app, action, position_ms).await,
        Target::Remote => crate::spotify::control(&app, action, position_ms).await,
    }
}

/// Reads (`percent` omitted) or sets Spotify's own volume for the window's current source.
/// Returns the level now, 0–100. On this computer that is the Spotify app's audio session
/// (Windows) or its `sound volume` (macOS); elsewhere the playing device's volume.
#[tauri::command]
pub async fn player_volume(
    app: AppHandle,
    state: tauri::State<'_, ControlState>,
    source: Target,
    percent: Option<u8>,
) -> Result<u8, String> {
    if !rate_allow(&mut state.volume_log.lock().unwrap(), Instant::now(), VOLUME_RATE_MAX) {
        return Err("Too many volume changes. Try again in a moment.".into());
    }
    let percent = percent.map(validate_volume).transpose()?;
    match source {
        Target::Local => crate::media::volume(percent).await,
        Target::Remote => crate::spotify::volume(&app, percent).await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_actions_and_positions() {
        assert_eq!(validate(Action::Toggle, None, 0), Ok(Command::Toggle));
        assert_eq!(validate(Action::Next, Some(5), 1000), Ok(Command::Next));
        assert_eq!(validate(Action::Previous, None, 1000), Ok(Command::Previous));
        assert!(validate(Action::Seek, None, 200_000).is_err(), "seek needs a position");
        assert_eq!(validate(Action::Seek, Some(0), 200_000), Ok(Command::Seek(0)));
        assert_eq!(validate(Action::Seek, Some(205_000), 200_000), Ok(Command::Seek(205_000)));
        assert!(validate(Action::Seek, Some(205_001), 200_000).is_err(), "past duration + 5 s");
        // Unknown duration: only the hard cap applies.
        assert_eq!(validate(Action::Seek, Some(3_600_000), 0), Ok(Command::Seek(3_600_000)));
        assert!(validate(Action::Seek, Some(u64::MAX), 0).is_err());
    }

    #[test]
    fn action_names_deserialize() {
        let a: Action = serde_json::from_str("\"previous\"").unwrap();
        assert_eq!(a, Action::Previous);
        assert!(serde_json::from_str::<Action>("\"rewind\"").is_err());
        let t: Target = serde_json::from_str("\"remote\"").unwrap();
        assert_eq!(t, Target::Remote);
        assert!(serde_json::from_str::<Target>("\"demo\"").is_err());
        // Positions are whole, non-negative ms.
        assert!(serde_json::from_str::<u64>("-1").is_err());
        assert!(serde_json::from_str::<u64>("1.5").is_err());
    }

    #[test]
    fn rate_limit_is_five_per_second() {
        let mut log = VecDeque::new();
        let t0 = Instant::now();
        for i in 0..5 {
            assert!(rate_allow(&mut log, t0 + Duration::from_millis(i * 10), RATE_MAX));
        }
        assert!(!rate_allow(&mut log, t0 + Duration::from_millis(100), RATE_MAX));
        assert!(!rate_allow(&mut log, t0 + Duration::from_millis(999), RATE_MAX));
        // The first one has left the window.
        assert!(rate_allow(&mut log, t0 + Duration::from_millis(1000), RATE_MAX));
    }

    #[test]
    fn volume_is_a_whole_percent() {
        assert_eq!(validate_volume(0), Ok(0));
        assert_eq!(validate_volume(100), Ok(100));
        assert!(validate_volume(101).is_err());
        assert!(validate_volume(u8::MAX).is_err());
        // Over u8, negative and fractional levels don't even deserialize.
        assert!(serde_json::from_str::<u8>("256").is_err());
        assert!(serde_json::from_str::<u8>("-1").is_err());
        assert!(serde_json::from_str::<u8>("50.5").is_err());
    }

    #[test]
    fn volume_has_its_own_budget() {
        // Dragging at one change per 150 ms (under 7 per second) never hits the limit.
        let mut log = VecDeque::new();
        let t0 = Instant::now();
        for i in 0..40 {
            assert!(rate_allow(&mut log, t0 + Duration::from_millis(i * 150), VOLUME_RATE_MAX));
        }
        let mut log = VecDeque::new();
        for _ in 0..VOLUME_RATE_MAX {
            assert!(rate_allow(&mut log, t0, VOLUME_RATE_MAX));
        }
        assert!(!rate_allow(&mut log, t0, VOLUME_RATE_MAX));
    }

    #[test]
    fn pending_waits_for_the_new_state() {
        // Seek to 60 s while playing, issued at t = 1000.
        let p = Pending::new(None, Some(60_000), true, 1_000);
        assert!(!p.met(true, 10_000, 1_200), "still the old position");
        assert!(p.met(true, 60_400, 1_500));
        assert!(p.met(true, 59_900, 900), "stamped just before the command");
        let p = Pending::new(Some(true), Some(60_000), true, 1_000);
        assert!(!p.met(false, 60_400, 1_500), "wrong play state");
        // Pause: position frozen.
        let p = Pending::new(Some(false), Some(30_000), false, 1_000);
        assert!(p.met(false, 30_000, 9_000));
        assert!(!p.met(true, 30_000, 1_100));
        // Only the play state matters for a toggle without a known position.
        let p = Pending::new(Some(true), None, true, 0);
        assert!(p.met(true, 123, 5));
        assert!(!p.expired(Instant::now()));
        assert!(p.expired(Instant::now() + PENDING_FOR));
    }
}
