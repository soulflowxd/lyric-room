//! Optional "remote" source: what Spotify is playing on another device (a phone, a
//! speaker), read from the official Spotify Web API.
//!
//! - Sign-in is OAuth 2.0 Authorization Code with PKCE, using the user's own Spotify
//!   developer app (Client ID only, no client secret).
//! - The redirect lands on a one-shot listener bound to 127.0.0.1 only.
//! - The refresh token lives in Windows Credential Manager (via `keyring`). The access
//!   token is kept in memory only. Tokens are never logged or sent to the webview.
//! - Only accounts.spotify.com, api.spotify.com and Spotify's image CDN are contacted.

use crate::control::{self, Action, Command, Pending};
use crate::media::{self, Art};
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, Notify};

#[path = "spotify_queue.rs"]
pub mod queue;

pub const REDIRECT_PORT: u16 = 43821;
pub const REDIRECT_URI: &str = "http://127.0.0.1:43821/callback";
const SCOPES: &str = "user-read-currently-playing user-read-playback-state user-modify-playback-state playlist-read-private playlist-read-collaborative";
/// Needed for play/pause, skip and seek. Sessions from before v0.4 don't have it.
const CONTROL_SCOPE: &str = "user-modify-playback-state";
/// Needed to list the user's playlists in the queue panel. Sessions from before v0.6 don't have it.
const PLAYLIST_SCOPE: &str = "playlist-read-private";
const AUTH_URL: &str = "https://accounts.spotify.com/authorize";
const TOKEN_URL: &str = "https://accounts.spotify.com/api/token";
const API: &str = "https://api.spotify.com/v1";
const KEYRING_SERVICE: &str = "app.lyricroom.desktop.spotify";
const KEYRING_USER: &str = "session";
const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_TEXT: usize = 500;
const MAX_JSON: usize = 512 * 1024;
const MAX_ART: usize = 4 * 1024 * 1024;

// ---------------------------------------------------------------------------
// State shared with the UI

#[derive(Serialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RemotePlaying {
    /// Spotify track id, or "local:<title>" for local files.
    pub track_id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    /// Largest cover image on Spotify's CDN (the UI gets the bytes via `remote-art`).
    pub art_url: Option<String>,
    pub duration_ms: i64,
    /// Filtered estimate of the position at `updated_at_ms` (see `SyncEstimator`). The UI
    /// extrapolates while `playing`.
    pub position_ms: i64,
    /// Unix ms (same wall clock as the webview's `Date.now()`) when the event was built.
    pub updated_at_ms: i64,
    pub playing: bool,
    pub device: Option<String>,
    /// Bumped whenever the estimate was reset (track change, play/pause, seek). The UI jumps
    /// straight to the new position on a new epoch and eases small corrections otherwise.
    pub sync_epoch: u64,
}

#[derive(Serialize, Clone, Default, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub connected: bool,
    pub connecting: bool,
    pub user: Option<String>,
    pub device: Option<String>,
    pub error: Option<String>,
    /// The sign-in includes permission to control playback (`user-modify-playback-state`).
    pub can_control: bool,
    /// A playback command was refused because the account isn't Premium.
    pub needs_premium: bool,
    /// The sign-in includes permission to read the user's playlists (`playlist-read-private`).
    pub can_read_playlists: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    status: Status,
    now: Option<RemotePlaying>,
    art: Option<Art>,
    redirect_uri: &'static str,
}

/// What we keep in Credential Manager. The Client ID is not secret but is needed to refresh.
#[derive(Serialize, Deserialize, Clone)]
struct Stored {
    client_id: String,
    refresh_token: String,
    /// Scopes Spotify granted (space-separated), from the latest token response.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    scope: Option<String>,
}

struct Access {
    token: String,
    expires: Instant,
}

#[derive(Default)]
struct Inner {
    session: Option<Stored>,
    access: Option<Access>,
    status: Status,
    now: Option<RemotePlaying>,
    art: Option<Art>,
    login_cancel: Option<oneshot::Sender<()>>,
    /// Bumped on connect/disconnect so results of in-flight requests from an old session are dropped.
    generation: u64,
    /// After a playback command: hold back polls that still show the old state.
    pending: Option<Pending>,
    /// After a playback command: the next accepted sample resets the sync estimator.
    force_snap: bool,
}

#[derive(Default)]
pub struct SpotifyState {
    inner: Mutex<Inner>,
    wake: Notify,
}

fn emit_status(app: &AppHandle) {
    let status = app.state::<SpotifyState>().inner.lock().unwrap().status.clone();
    let _ = app.emit("spotify-status", status);
}

fn set_now(app: &AppHandle, generation: u64, next: Option<RemotePlaying>) {
    let st = app.state::<SpotifyState>();
    let changed = {
        let mut g = st.inner.lock().unwrap();
        if g.generation != generation {
            return;
        }
        let changed = meaningfully_changed(&g.now, &next);
        if changed {
            g.now = next.clone();
        }
        changed
    };
    if changed {
        let _ = app.emit("remote-playing", next);
    }
}

/// Positions are already filtered (`SyncEstimator`), so every correction above a few ms is
/// passed on; smaller ones aren't worth an event (and a re-render).
fn meaningfully_changed(prev: &Option<RemotePlaying>, next: &Option<RemotePlaying>) -> bool {
    match (prev, next) {
        (None, None) => false,
        (Some(a), Some(b)) => {
            if a.track_id != b.track_id
                || a.title != b.title
                || a.artist != b.artist
                || a.playing != b.playing
                || a.duration_ms != b.duration_ms
                || a.device != b.device
                || a.art_url != b.art_url
                || a.sync_epoch != b.sync_epoch
            {
                return true;
            }
            let expected = if a.playing {
                a.position_ms + (b.updated_at_ms - a.updated_at_ms)
            } else {
                a.position_ms
            };
            (b.position_ms - expected).abs() > EMIT_THRESHOLD_MS
        }
        _ => true,
    }
}

// ---------------------------------------------------------------------------
// Playback clock estimation
//
// The Web API only gives `progress_ms` at some moment during a request whose round trip
// varies from ~100 ms to seconds. Each poll is a noisy measurement of one quantity: the
// offset between the remote position and this PC's monotonic clock (position = offset + t
// while playing). A scalar Kalman filter tracks it: fast requests (small timing
// uncertainty) are trusted more than slow ones, implausible samples are rejected, and
// seeks, track changes and play/pause reset it. Spotify's `timestamp` field is deliberately
// not used: it marks the last state change, not when `progress_ms` was sampled.

/// Spotify's own jitter in reported progress (device report timing, rounding), ms.
const PROGRESS_JITTER_MS: f64 = 100.0;
/// How fast confidence in the offset decays, ms² per second (clock drift, Spotify hiccups).
const PROCESS_NOISE_MS2_PER_S: f64 = 400.0;
/// Errors beyond these (after allowing for request timing) are seeks, not drift: snap.
/// Backwards is stricter: a jump back is almost always the user scrubbing.
const SNAP_AHEAD_MS: f64 = 1500.0;
const SNAP_BEHIND_MS: f64 = 600.0;
/// Requests slower than this say too little about timing to correct drift with.
const MAX_USEFUL_RTT_MS: f64 = 2500.0;
/// Paused progress is exact; a bigger change while paused means a scrub.
const PAUSED_MOVE_MS: f64 = 50.0;
/// Estimate changes smaller than this aren't emitted.
const EMIT_THRESHOLD_MS: i64 = 15;

#[derive(Debug, Clone, Copy, PartialEq)]
enum Outcome {
    /// Estimate reset to this sample.
    Snap,
    /// Sample folded into the estimate.
    Corrected,
    /// Sample ignored as an outlier.
    Rejected,
    /// Paused and unchanged.
    Paused,
}

struct Sample<'a> {
    /// Identifies the track; any change snaps.
    key: &'a str,
    playing: bool,
    position_ms: f64,
    /// When the position was most likely sampled: request midpoint, monotonic ms.
    at_ms: f64,
    rtt_ms: f64,
}

#[derive(Default)]
struct SyncEstimator {
    initialized: bool,
    key: String,
    playing: bool,
    /// Position = offset + t while playing, or just offset while paused.
    offset: f64,
    /// Variance of `offset`, ms².
    var: f64,
    last_at: f64,
    /// Consecutive outliers on the same side (+1 / -1).
    outliers: u32,
    outlier_sign: f64,
    epoch: u64,
}

/// Measurement variance: Spotify's jitter plus the timing uncertainty of the request.
/// The sample time is anywhere in the round trip; uniform over ±rtt/2 has variance rtt²/12.
fn measurement_var(rtt_ms: f64) -> f64 {
    PROGRESS_JITTER_MS * PROGRESS_JITTER_MS + rtt_ms * rtt_ms / 12.0
}

impl SyncEstimator {
    fn position_at(&self, t_ms: f64) -> f64 {
        if self.playing {
            self.offset + t_ms
        } else {
            self.offset
        }
    }

    fn reset(&mut self) {
        let epoch = self.epoch;
        *self = SyncEstimator { epoch, ..SyncEstimator::default() };
    }

    fn snap(&mut self, s: &Sample) -> Outcome {
        self.initialized = true;
        self.key = s.key.to_string();
        self.playing = s.playing;
        self.offset = if s.playing { s.position_ms - s.at_ms } else { s.position_ms };
        // One unconfirmed sample: keep the gate wide so the next ones can pull it in quickly.
        self.var = 2.0 * measurement_var(s.rtt_ms);
        self.last_at = s.at_ms;
        self.outliers = 0;
        self.epoch += 1;
        Outcome::Snap
    }

    fn observe(&mut self, s: &Sample) -> Outcome {
        if !self.initialized || s.key != self.key || s.playing != self.playing {
            return self.snap(s);
        }
        if !s.playing {
            self.last_at = s.at_ms;
            return if (s.position_ms - self.offset).abs() > PAUSED_MOVE_MS { self.snap(s) } else { Outcome::Paused };
        }

        let err = s.position_ms - self.position_at(s.at_ms);
        // Even a slow request bounds the sample time to within rtt/2, so a jump beyond that is real.
        let slack = (s.rtt_ms / 2.0).min(1000.0);
        if err > SNAP_AHEAD_MS + slack || err < -(SNAP_BEHIND_MS + slack) {
            return self.snap(s);
        }

        // Time update: confidence decays between samples.
        let dt_s = ((s.at_ms - self.last_at) / 1000.0).max(0.0);
        let mut prior = self.var + PROCESS_NOISE_MS2_PER_S * dt_s;
        self.last_at = s.at_ms;
        if s.rtt_ms > MAX_USEFUL_RTT_MS {
            self.var = prior;
            return Outcome::Rejected;
        }
        let r = measurement_var(s.rtt_ms);

        // Gate at 3 sigma. One stray sample is dropped; two in a row on the same side mean
        // the remote really moved (e.g. the phone rebuffered), so accept and trust it.
        let sign = err.signum();
        if err * err > 9.0 * (prior + r) {
            if self.outliers == 0 || sign != self.outlier_sign {
                self.outliers = 1;
                self.outlier_sign = sign;
                self.var = prior;
                return Outcome::Rejected;
            }
            prior = prior.max(err * err);
        }
        self.outliers = 0;

        let gain = prior / (prior + r);
        self.offset += gain * err;
        self.var = (1.0 - gain) * prior;
        Outcome::Corrected
    }
}

/// Monotonic ms since `origin`.
fn mono_ms(origin: Instant, t: Instant) -> f64 {
    t.saturating_duration_since(origin).as_secs_f64() * 1000.0
}

// ---------------------------------------------------------------------------
// Commands

#[tauri::command]
pub fn spotify_snapshot(state: tauri::State<'_, SpotifyState>) -> Snapshot {
    let g = state.inner.lock().unwrap();
    Snapshot { status: g.status.clone(), now: g.now.clone(), art: g.art.clone(), redirect_uri: REDIRECT_URI }
}

#[tauri::command]
pub async fn spotify_connect(app: AppHandle, client_id: String) -> Result<Status, String> {
    let client_id = client_id.trim().to_string();
    if !valid_client_id(&client_id) {
        return Err("That doesn't look like a Spotify Client ID (32 letters and digits).".into());
    }
    let (tx, rx) = oneshot::channel();
    {
        let st = app.state::<SpotifyState>();
        let mut g = st.inner.lock().unwrap();
        if g.login_cancel.is_some() {
            return Err("Already waiting for the browser sign-in.".into());
        }
        g.login_cancel = Some(tx);
        g.status.connecting = true;
        g.status.error = None;
    }
    emit_status(&app);

    let result = login(&app, &client_id, rx).await;

    let status = {
        let st = app.state::<SpotifyState>();
        let mut g = st.inner.lock().unwrap();
        g.login_cancel = None;
        g.status.connecting = false;
        if let Err(e) = &result {
            g.status.error = Some(e.clone());
        }
        g.status.clone()
    };
    emit_status(&app);
    result.map(|_| status)
}

#[tauri::command]
pub fn spotify_cancel_connect(state: tauri::State<'_, SpotifyState>) {
    if let Some(tx) = state.inner.lock().unwrap().login_cancel.take() {
        let _ = tx.send(());
    }
}

#[tauri::command]
pub fn spotify_disconnect(app: AppHandle) -> Result<(), String> {
    {
        let st = app.state::<SpotifyState>();
        let mut g = st.inner.lock().unwrap();
        if let Some(tx) = g.login_cancel.take() {
            let _ = tx.send(());
        }
        g.session = None;
        g.access = None;
        g.now = None;
        g.art = None;
        g.generation += 1;
        g.status = Status::default();
    }
    let deleted = keyring_delete();
    emit_status(&app);
    let _ = app.emit("remote-playing", None::<RemotePlaying>);
    deleted
}

// ---------------------------------------------------------------------------
// Validation helpers

/// True if the space-separated scope list contains `want`.
fn has_scope(scope: Option<&str>, want: &str) -> bool {
    scope.is_some_and(|s| s.split_whitespace().any(|x| x == want))
}

fn valid_client_id(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// Tokens go into an HTTP header and Credential Manager: printable ASCII only, bounded length.
fn valid_token(s: &str) -> bool {
    (1..=2048).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_graphic())
}

/// Trim, drop control characters, cap length.
fn clean_text(s: Option<&str>) -> String {
    s.unwrap_or("")
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_TEXT)
        .collect::<String>()
        .trim()
        .to_string()
}

fn valid_track_id(s: &str) -> bool {
    (1..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// Cover art must be HTTPS on Spotify's image CDN.
fn valid_art_url(s: &str) -> bool {
    let Ok(u) = reqwest::Url::parse(s) else { return false };
    if u.scheme() != "https" || u.port().is_some() || !u.username().is_empty() {
        return false;
    }
    let Some(host) = u.host_str() else { return false };
    host == "i.scdn.co" || host.ends_with(".scdn.co") || host.ends_with(".spotifycdn.com")
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn random_b64(n: usize) -> Result<String, String> {
    let mut buf = vec![0u8; n];
    getrandom::fill(&mut buf).map_err(|_| "Couldn't get secure random bytes.".to_string())?;
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(buf))
}

fn pkce_challenge(verifier: &str) -> String {
    use sha2::{Digest, Sha256};
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

// ---------------------------------------------------------------------------
// Credential Manager (Windows) / Keychain (macOS)

const STORE_UNAVAILABLE: &str = if cfg!(target_os = "macos") {
    "The macOS Keychain is unavailable."
} else {
    "Windows Credential Manager is unavailable."
};

fn keyring_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(|_| STORE_UNAVAILABLE.to_string())
}

fn keyring_load() -> Option<Stored> {
    let secret = keyring_entry().ok()?.get_password().ok()?;
    let s: Stored = serde_json::from_str(&secret).ok()?;
    (valid_client_id(&s.client_id) && valid_token(&s.refresh_token)).then_some(s)
}

fn keyring_save(s: &Stored) -> Result<(), String> {
    let json = serde_json::to_string(s).map_err(|_| "Couldn't save the sign-in.".to_string())?;
    keyring_entry()?
        .set_password(&json)
        .map_err(|_| "Couldn't save the sign-in to the system credential store.".to_string())
}

fn keyring_delete() -> Result<(), String> {
    match keyring_entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("Couldn't remove the sign-in from the system credential store.".into()),
    }
}

// ---------------------------------------------------------------------------
// HTTP

fn client() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| {
        reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(12))
            .user_agent(concat!("LyricRoom/", env!("CARGO_PKG_VERSION")))
            .build()
            .expect("HTTP client")
    })
}

#[derive(Debug)]
enum ApiError {
    /// 401: access token expired or revoked; refresh and retry.
    Unauthorized,
    /// 403: e.g. the account isn't allowed to use this developer app.
    Forbidden,
    RateLimited(Duration),
    /// The refresh token no longer works; the user must connect again.
    Revoked,
    Other(String),
}

impl ApiError {
    fn message(&self) -> String {
        match self {
            ApiError::Unauthorized => "Spotify didn't accept the sign-in.".into(),
            ApiError::Forbidden => "Spotify refused access. In the developer dashboard, check that your account is allowed under User Management.".into(),
            ApiError::RateLimited(_) => "Spotify is rate limiting requests. Try again in a moment.".into(),
            ApiError::Revoked => "Spotify access was revoked. Connect again.".into(),
            ApiError::Other(m) => m.clone(),
        }
    }
}

fn net_err(_: reqwest::Error) -> ApiError {
    // reqwest errors can include URLs; ours never contain tokens, but keep the message generic anyway.
    ApiError::Other("Couldn't reach Spotify.".into())
}

fn retry_after(resp: &reqwest::Response) -> Duration {
    let secs = resp
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<u64>().ok())
        .unwrap_or(5);
    Duration::from_secs(secs.clamp(1, 3600))
}

async fn body_limited(mut resp: reqwest::Response, limit: usize) -> Result<Vec<u8>, ApiError> {
    if resp.content_length().is_some_and(|n| n > limit as u64) {
        return Err(ApiError::Other("Response from Spotify was too large.".into()));
    }
    let mut buf = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(net_err)? {
        if buf.len() + chunk.len() > limit {
            return Err(ApiError::Other("Response from Spotify was too large.".into()));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    token_type: String,
    expires_in: i64,
    refresh_token: Option<String>,
    scope: Option<String>,
}

#[derive(Deserialize)]
struct TokenErrorBody {
    error: Option<String>,
}

struct Tokens {
    access: Access,
    refresh: Option<String>,
    scope: Option<String>,
}

async fn token_request(form: &[(&str, &str)]) -> Result<Tokens, ApiError> {
    let resp = client().post(TOKEN_URL).form(form).send().await.map_err(net_err)?;
    let status = resp.status().as_u16();
    if status == 429 {
        return Err(ApiError::RateLimited(retry_after(&resp)));
    }
    if status == 400 || status == 401 {
        let body = body_limited(resp, 16 * 1024).await.unwrap_or_default();
        let code = serde_json::from_slice::<TokenErrorBody>(&body).ok().and_then(|b| b.error).unwrap_or_default();
        if code == "invalid_grant" {
            return Err(ApiError::Revoked);
        }
        // Only show error codes that look like OAuth codes (e.g. invalid_client), never free text.
        let code: String = code.chars().filter(|c| c.is_ascii_lowercase() || *c == '_').take(40).collect();
        return Err(ApiError::Other(if code.is_empty() {
            format!("Spotify rejected the sign-in ({status}).")
        } else {
            format!("Spotify rejected the sign-in ({code}). Check the Client ID and redirect URI.")
        }));
    }
    if status != 200 {
        return Err(ApiError::Other(format!("Spotify sign-in failed ({status}).")));
    }
    let body = body_limited(resp, 64 * 1024).await?;
    let t: TokenResponse = serde_json::from_slice(&body).map_err(|_| ApiError::Other("Unexpected reply from Spotify.".into()))?;
    if !t.token_type.eq_ignore_ascii_case("bearer") || !valid_token(&t.access_token) {
        return Err(ApiError::Other("Unexpected reply from Spotify.".into()));
    }
    if t.scope.is_some() {
        if !has_scope(t.scope.as_deref(), "user-read-currently-playing") {
            return Err(ApiError::Other("Spotify didn't grant permission to read what's playing.".into()));
        }
    }
    let refresh = match t.refresh_token {
        Some(r) if valid_token(&r) => Some(r),
        Some(_) => return Err(ApiError::Other("Unexpected reply from Spotify.".into())),
        None => None,
    };
    let secs = t.expires_in.clamp(60, 86_400) as u64;
    // Only scope-like text: lowercase letters, '-' and spaces.
    let scope = t
        .scope
        .map(|s| s.chars().filter(|c| c.is_ascii_lowercase() || *c == '-' || *c == ' ').take(1024).collect::<String>());
    Ok(Tokens { access: Access { token: t.access_token, expires: Instant::now() + Duration::from_secs(secs) }, refresh, scope })
}

/// GET a Web API path. `Ok(None)` = 204 No Content.
async fn api_get(path: &str, token: &str) -> Result<Option<Vec<u8>>, ApiError> {
    api_get_timed(path, token).await.map(|(body, _)| body)
}

/// Like `api_get`, plus when the response headers arrived. The server builds the reply just
/// before sending headers, so that (not the end of the body download) closes the round trip.
async fn api_get_timed(path: &str, token: &str) -> Result<(Option<Vec<u8>>, Instant), ApiError> {
    let resp = client().get(format!("{API}{path}")).bearer_auth(token).send().await.map_err(net_err)?;
    let headers_at = Instant::now();
    api_body(resp).await.map(|b| (b, headers_at))
}

async fn api_body(resp: reqwest::Response) -> Result<Option<Vec<u8>>, ApiError> {
    match resp.status().as_u16() {
        200 => Ok(Some(body_limited(resp, MAX_JSON).await?)),
        204 => Ok(None),
        401 => Err(ApiError::Unauthorized),
        403 => Err(ApiError::Forbidden),
        429 => Err(ApiError::RateLimited(retry_after(&resp))),
        s => Err(ApiError::Other(format!("Spotify API error ({s})."))),
    }
}

// Web API response shapes. Everything optional: we validate rather than trust.

#[derive(Deserialize)]
struct Me {
    display_name: Option<String>,
    id: Option<String>,
}

#[derive(Deserialize)]
struct CurrentlyPlaying {
    is_playing: Option<bool>,
    progress_ms: Option<i64>,
    currently_playing_type: Option<String>,
    item: Option<TrackObj>,
}

#[derive(Deserialize)]
struct TrackObj {
    id: Option<String>,
    name: Option<String>,
    duration_ms: Option<i64>,
    artists: Option<Vec<Named>>,
    album: Option<AlbumObj>,
    #[serde(rename = "type")]
    kind: Option<String>,
}

#[derive(Deserialize)]
struct Named {
    name: Option<String>,
}

#[derive(Deserialize)]
struct AlbumObj {
    name: Option<String>,
    images: Option<Vec<ImageObj>>,
}

#[derive(Deserialize)]
struct ImageObj {
    url: Option<String>,
    width: Option<i64>,
    height: Option<i64>,
}

#[derive(Deserialize)]
struct PlayerObj {
    device: Option<DeviceObj>,
}

#[derive(Deserialize)]
struct DeviceObj {
    name: Option<String>,
    /// 0–100; null on devices that don't report it.
    volume_percent: Option<i64>,
    /// False on devices whose volume other apps may not change (e.g. some speakers, iOS).
    supports_volume: Option<bool>,
}

const DAY_MS: i64 = 24 * 3600 * 1000;

/// Turns a currently-playing reply into our shape, or None for ads, podcasts and junk.
fn to_remote(cp: CurrentlyPlaying, updated_at_ms: i64, device: Option<String>) -> Option<RemotePlaying> {
    if cp.currently_playing_type.as_deref().is_some_and(|t| t != "track") {
        return None;
    }
    let item = cp.item?;
    if item.kind.as_deref().is_some_and(|k| k != "track") {
        return None;
    }
    let title = clean_text(item.name.as_deref());
    if title.is_empty() {
        return None;
    }
    let artist = item
        .artists
        .unwrap_or_default()
        .iter()
        .map(|a| clean_text(a.name.as_deref()))
        .filter(|n| !n.is_empty())
        .take(10)
        .collect::<Vec<_>>()
        .join(", ");
    let (album, images) = match item.album {
        Some(a) => (clean_text(a.name.as_deref()), a.images.unwrap_or_default()),
        None => (String::new(), Vec::new()),
    };
    let art_url = images
        .into_iter()
        .filter_map(|i| {
            let url = i.url?;
            valid_art_url(&url).then(|| (i.width.unwrap_or(0).max(0) * i.height.unwrap_or(0).max(0), url))
        })
        .max_by_key(|(area, _)| *area)
        .map(|(_, url)| url);
    let track_id = match item.id.as_deref() {
        Some(id) if valid_track_id(id) => id.to_string(),
        _ => format!("local:{title}"),
    };
    let duration_ms = item.duration_ms.unwrap_or(0).clamp(0, DAY_MS);
    let mut position_ms = cp.progress_ms.unwrap_or(0).clamp(0, DAY_MS);
    if duration_ms > 0 {
        position_ms = position_ms.min(duration_ms);
    }
    Some(RemotePlaying {
        track_id,
        title,
        artist,
        album,
        art_url,
        duration_ms,
        position_ms,
        updated_at_ms,
        playing: cp.is_playing.unwrap_or(false),
        device,
        sync_epoch: 0,
    })
}

async fn fetch_user(token: &str) -> Option<String> {
    let body = api_get("/me", token).await.ok()??;
    let me: Me = serde_json::from_slice(&body).ok()?;
    let name = clean_text(me.display_name.as_deref());
    let name = if name.is_empty() { clean_text(me.id.as_deref()) } else { name };
    (!name.is_empty()).then_some(name)
}

/// Returns Ok(None) when there is no active device (204).
async fn fetch_device(token: &str) -> Result<Option<String>, ApiError> {
    let Some(body) = api_get("/me/player", token).await? else { return Ok(None) };
    let p: PlayerObj = serde_json::from_slice(&body).map_err(|_| ApiError::Other("Unexpected reply from Spotify.".into()))?;
    Ok(p.device.map(|d| clean_text(d.name.as_deref())).filter(|n| !n.is_empty()))
}

async fn fetch_art(url: &str) -> Option<String> {
    if !valid_art_url(url) {
        return None;
    }
    let resp = client().get(url).send().await.ok()?;
    if resp.status().as_u16() != 200 {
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
    let bytes = body_limited(resp, MAX_ART).await.ok()?;
    if bytes.is_empty() {
        return None;
    }
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(format!("data:{mime};base64,{b64}"))
}

// ---------------------------------------------------------------------------
// Sign-in

async fn bind_listener() -> Result<TcpListener, String> {
    // A just-cancelled sign-in may still be releasing the port; retry briefly.
    for _ in 0..10 {
        if let Ok(l) = TcpListener::bind(("127.0.0.1", REDIRECT_PORT)).await {
            return Ok(l);
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    Err(format!("Port {REDIRECT_PORT} on 127.0.0.1 is busy. Close whatever is using it and try again."))
}

async fn login(app: &AppHandle, client_id: &str, cancel: oneshot::Receiver<()>) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;

    let verifier = random_b64(64)?; // 86 chars, within PKCE's 43..128
    let challenge = pkce_challenge(&verifier);
    let state = random_b64(32)?;

    let listener = bind_listener().await?;
    let url = reqwest::Url::parse_with_params(
        AUTH_URL,
        &[
            ("client_id", client_id),
            ("response_type", "code"),
            ("redirect_uri", REDIRECT_URI),
            ("code_challenge_method", "S256"),
            ("code_challenge", challenge.as_str()),
            ("state", state.as_str()),
            ("scope", SCOPES),
        ],
    )
    .map_err(|_| "Couldn't build the sign-in link.".to_string())?;
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|_| "Couldn't open the browser.".to_string())?;

    let code = tokio::select! {
        r = tokio::time::timeout(LOGIN_TIMEOUT, wait_for_callback(&listener, &state)) => match r {
            Ok(r) => r?,
            Err(_) => return Err("Sign-in timed out after 5 minutes.".into()),
        },
        _ = cancel => return Err("Sign-in cancelled.".into()),
    };
    drop(listener);

    let tokens = token_request(&[
        ("grant_type", "authorization_code"),
        ("code", code.as_str()),
        ("redirect_uri", REDIRECT_URI),
        ("client_id", client_id),
        ("code_verifier", verifier.as_str()),
    ])
    .await
    .map_err(|e| e.message())?;
    let refresh = tokens.refresh.ok_or("Spotify didn't return a refresh token.")?;
    let can_control = has_scope(tokens.scope.as_deref(), CONTROL_SCOPE);
    let can_read_playlists = has_scope(tokens.scope.as_deref(), PLAYLIST_SCOPE);
    let stored = Stored { client_id: client_id.to_string(), refresh_token: refresh, scope: tokens.scope.clone() };
    let user = fetch_user(&tokens.access.token).await;

    let st = app.state::<SpotifyState>();
    {
        let mut g = st.inner.lock().unwrap();
        // Cancel or Disconnect during the token exchange takes `login_cancel`; honour it
        // instead of saving a session the user already backed out of.
        if g.login_cancel.is_none() {
            return Err("Sign-in cancelled.".into());
        }
        keyring_save(&stored)?;
        g.session = Some(stored);
        g.access = Some(tokens.access);
        g.generation += 1;
        g.now = None;
        g.art = None;
        // `connecting` is cleared by spotify_connect once this returns.
        g.pending = None;
        g.force_snap = false;
        g.status = Status { connected: true, connecting: true, user, device: None, error: None, can_control, needs_premium: false, can_read_playlists };
    }
    st.wake.notify_one();
    Ok(())
}

/// Waits for the browser's redirect to /callback and returns the authorization code.
/// Connections without a request (browser pre-connects) or for other paths (e.g. /favicon.ico)
/// get a 404 and are skipped; the first /callback request ends the wait either way.
async fn wait_for_callback(listener: &TcpListener, expected_state: &str) -> Result<String, String> {
    // Bounded overall by LOGIN_TIMEOUT in the caller.
    loop {
        let (mut sock, peer) = listener.accept().await.map_err(|_| "Sign-in listener failed.".to_string())?;
        if !peer.ip().is_loopback() {
            continue;
        }
        let head = match tokio::time::timeout(Duration::from_secs(3), read_head(&mut sock)).await {
            Ok(Some(h)) => h,
            _ => continue,
        };
        let Some(target) = request_target(&head) else {
            respond(&mut sock, "400 Bad Request", "Bad request.").await;
            continue;
        };
        let Ok(url) = reqwest::Url::parse(&format!("http://127.0.0.1{target}")) else {
            respond(&mut sock, "400 Bad Request", "Bad request.").await;
            continue;
        };
        if url.path() != "/callback" {
            respond(&mut sock, "404 Not Found", "Not found.").await;
            continue;
        }
        // A request without our state (stray or forged) must not end the wait.
        if !state_matches(&url, expected_state) {
            respond(&mut sock, "400 Bad Request", "Bad request.").await;
            continue;
        }
        let outcome = check_callback(&url, expected_state);
        let page = match &outcome {
            Ok(_) => "Connected. You can close this tab and go back to Lyric Room.",
            Err(_) => "Sign-in didn't complete. Go back to Lyric Room for details.",
        };
        respond(&mut sock, "200 OK", page).await;
        return outcome;
    }
}

fn state_matches(url: &reqwest::Url, expected_state: &str) -> bool {
    let state = url.query_pairs().find(|(k, _)| k == "state").map(|(_, v)| v.into_owned()).unwrap_or_default();
    ct_eq(state.as_bytes(), expected_state.as_bytes())
}

fn check_callback(url: &reqwest::Url, expected_state: &str) -> Result<String, String> {
    let mut code = None;
    let mut state = None;
    let mut error = None;
    for (k, v) in url.query_pairs() {
        match k.as_ref() {
            "code" => code = Some(v.into_owned()),
            "state" => state = Some(v.into_owned()),
            "error" => error = Some(v.into_owned()),
            _ => {}
        }
    }
    if !ct_eq(state.unwrap_or_default().as_bytes(), expected_state.as_bytes()) {
        return Err("Sign-in failed a security check (state mismatch). Try again.".into());
    }
    if let Some(e) = error {
        return Err(if e == "access_denied" {
            "You declined access in Spotify.".into()
        } else {
            "Spotify reported a sign-in error. Check the redirect URI in your app settings.".into()
        });
    }
    match code {
        Some(c) if (1..=2048).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_graphic()) => Ok(c),
        _ => Err("Spotify didn't send a sign-in code.".into()),
    }
}

async fn read_head(sock: &mut TcpStream) -> Option<String> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    loop {
        let n = sock.read(&mut chunk).await.ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.windows(4).any(|w| w == b"\r\n\r\n") {
            return String::from_utf8(buf).ok();
        }
        if buf.len() > 8 * 1024 {
            return None;
        }
    }
}

/// "GET /callback?code=... HTTP/1.1" -> "/callback?code=..."
fn request_target(head: &str) -> Option<&str> {
    let line = head.lines().next()?;
    let mut parts = line.split(' ');
    let (method, target, version) = (parts.next()?, parts.next()?, parts.next()?);
    (method == "GET" && target.starts_with('/') && version.starts_with("HTTP/")).then_some(target)
}

async fn respond(sock: &mut TcpStream, status: &str, message: &str) {
    let body = format!(
        "<!doctype html><meta charset=utf-8><title>Lyric Room</title>\
         <body style=\"font:16px system-ui;background:#111;color:#eee;display:grid;place-items:center;height:100vh;margin:0\">\
         <p>{message}</p>"
    );
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
         Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\n\
         Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\n\
         Connection: close\r\n\r\n",
        body.len()
    );
    let _ = sock.write_all(head.as_bytes()).await;
    let _ = sock.write_all(body.as_bytes()).await;
    let _ = sock.shutdown().await;
}

// ---------------------------------------------------------------------------
// Playback control (needs `user-modify-playback-state` and Spotify Premium)

const RECONNECT_MSG: &str = "Reconnect to allow playback control.";
const PREMIUM_MSG: &str = "Controlling playback on other devices needs Spotify Premium.";
const NO_DEVICE_MSG: &str = "No active Spotify device. Start playing on your phone first.";
const NO_VOLUME_MSG: &str = "This device doesn't let other apps change its volume.";

#[derive(Debug, PartialEq)]
enum CommandError {
    Unauthorized,
    PremiumRequired,
    MissingScope,
    NoActiveDevice,
    VolumeDisallowed,
    Forbidden,
    RateLimited,
    Other(String),
}

#[derive(Deserialize)]
struct ErrorBody {
    error: Option<ErrorObj>,
}

#[derive(Deserialize)]
struct ErrorObj {
    message: Option<String>,
    reason: Option<String>,
}

/// Maps a failed player command (status + JSON body) to what the UI should say.
fn command_error(status: u16, body: &[u8]) -> CommandError {
    let err = serde_json::from_slice::<ErrorBody>(body).ok().and_then(|b| b.error);
    let reason = err.as_ref().and_then(|e| e.reason.clone()).unwrap_or_default();
    let message = err.and_then(|e| e.message).unwrap_or_default().to_ascii_lowercase();
    match status {
        401 => CommandError::Unauthorized,
        403 if reason == "PREMIUM_REQUIRED" || message.contains("premium") => CommandError::PremiumRequired,
        403 if reason == "VOLUME_CONTROL_DISALLOW" => CommandError::VolumeDisallowed,
        403 if message.contains("scope") => CommandError::MissingScope,
        403 => CommandError::Forbidden,
        404 => CommandError::NoActiveDevice,
        429 => CommandError::RateLimited,
        s => CommandError::Other(format!("Spotify couldn't do that ({s}).")),
    }
}

async fn api_command(method: reqwest::Method, path: &str, token: &str) -> Result<(), CommandError> {
    let resp = client()
        .request(method, format!("{API}{path}"))
        .bearer_auth(token)
        // Spotify rejects body-less PUT/POST without an explicit length.
        .header(reqwest::header::CONTENT_LENGTH, "0")
        .send()
        .await
        .map_err(|_| CommandError::Other("Couldn't reach Spotify.".into()))?;
    let status = resp.status().as_u16();
    if (200..300).contains(&status) {
        return Ok(());
    }
    let body = body_limited(resp, 16 * 1024).await.unwrap_or_default();
    Err(command_error(status, &body))
}

/// Web API request for a command: (method, path). `playing` picks pause or play for a toggle.
fn command_request(cmd: Command, playing: bool) -> (reqwest::Method, String) {
    use reqwest::Method;
    match cmd {
        Command::Toggle if playing => (Method::PUT, "/me/player/pause".into()),
        Command::Toggle => (Method::PUT, "/me/player/play".into()),
        Command::Next => (Method::POST, "/me/player/next".into()),
        Command::Previous => (Method::POST, "/me/player/previous".into()),
        Command::Seek(ms) => (Method::PUT, format!("/me/player/seek?position_ms={ms}")),
    }
}

/// Play/pause, next, previous or seek on the device Spotify is playing on.
pub async fn control(app: &AppHandle, action: Action, position_ms: Option<u64>) -> Result<(), String> {
    let (before, has_session, can_control) = {
        let st = app.state::<SpotifyState>();
        let g = st.inner.lock().unwrap();
        (g.now.clone(), g.session.is_some(), g.status.can_control)
    };
    if !has_session {
        return Err("Connect Spotify first.".into());
    }
    if !can_control {
        return Err(RECONNECT_MSG.into());
    }
    let cmd = control::validate(action, position_ms, before.as_ref().map_or(0, |n| n.duration_ms))?;
    let (method, path) = command_request(cmd, before.as_ref().is_some_and(|n| n.playing));
    let generation = send_command(app, method, &path).await?;
    after_command(app, generation, before, cmd);
    Ok(())
}

/// Sends one player command, refreshing the token once if it expired early. Returns the
/// session generation it ran under, or what the UI should say.
async fn send_command(app: &AppHandle, method: reqwest::Method, path: &str) -> Result<u64, String> {
    let mut retried = false;
    loop {
        let (token, generation) = ensure_token(app).await.map_err(|e| e.message())?;
        match api_command(method.clone(), path, &token).await {
            Ok(()) => return Ok(generation),
            Err(CommandError::Unauthorized) if !retried => {
                // Expired early: refresh once and retry.
                app.state::<SpotifyState>().inner.lock().unwrap().access = None;
                retried = true;
            }
            Err(e) => {
                let st = app.state::<SpotifyState>();
                let status_changed = {
                    let mut g = st.inner.lock().unwrap();
                    match e {
                        // A reply from a session the user has since replaced says nothing about this one.
                        _ if g.generation != generation => false,
                        CommandError::PremiumRequired if !g.status.needs_premium => {
                            g.status.needs_premium = true;
                            true
                        }
                        CommandError::MissingScope if g.status.can_control => {
                            g.status.can_control = false;
                            true
                        }
                        _ => false,
                    }
                };
                if status_changed {
                    emit_status(app);
                }
                return Err(match e {
                    CommandError::PremiumRequired => PREMIUM_MSG.into(),
                    CommandError::MissingScope => RECONNECT_MSG.into(),
                    CommandError::NoActiveDevice => NO_DEVICE_MSG.into(),
                    CommandError::VolumeDisallowed => NO_VOLUME_MSG.into(),
                    CommandError::Unauthorized => ApiError::Unauthorized.message(),
                    CommandError::Forbidden => ApiError::Forbidden.message(),
                    CommandError::RateLimited => ApiError::RateLimited(Duration::ZERO).message(),
                    CommandError::Other(m) => m,
                });
            }
        }
    }
}

/// The playing device's volume from a `/me/player` reply.
fn device_volume(device: Option<DeviceObj>) -> Result<u8, &'static str> {
    let device = device.ok_or(NO_DEVICE_MSG)?;
    if device.supports_volume == Some(false) {
        return Err(NO_VOLUME_MSG);
    }
    device
        .volume_percent
        .filter(|v| (0..=100).contains(v))
        .map(|v| v as u8)
        .ok_or(NO_VOLUME_MSG)
}

/// Reads (`set` = None) or sets the volume of the device Spotify is playing on, 0–100.
/// Reading works on any account; changing it needs Premium, like the other controls.
pub async fn volume(app: &AppHandle, set: Option<u8>) -> Result<u8, String> {
    let (has_session, can_control) = {
        let st = app.state::<SpotifyState>();
        let g = st.inner.lock().unwrap();
        (g.session.is_some(), g.status.can_control)
    };
    if !has_session {
        return Err("Connect Spotify first.".into());
    }
    let Some(percent) = set else {
        let (token, _) = ensure_token(app).await.map_err(|e| e.message())?;
        let Some(body) = api_get("/me/player", &token).await.map_err(|e| e.message())? else {
            return Err(NO_DEVICE_MSG.into());
        };
        let p: PlayerObj = serde_json::from_slice(&body).map_err(|_| "Unexpected reply from Spotify.".to_string())?;
        return device_volume(p.device).map_err(String::from);
    };
    if !can_control {
        return Err(RECONNECT_MSG.into());
    }
    let percent = control::validate_volume(percent)?;
    let generation = send_command(app, reqwest::Method::PUT, &format!("/me/player/volume?volume_percent={percent}")).await?;
    // It worked, so the account can control playback after all.
    let st = app.state::<SpotifyState>();
    let cleared = {
        let mut g = st.inner.lock().unwrap();
        let clear = g.generation == generation && g.status.needs_premium;
        if clear {
            g.status.needs_premium = false;
        }
        clear
    };
    if cleared {
        emit_status(app);
    }
    Ok(percent)
}

/// Shows the expected result at once, then polls soon to confirm it.
fn after_command(app: &AppHandle, generation: u64, before: Option<RemotePlaying>, cmd: Command) {
    let st = app.state::<SpotifyState>();
    let predicted = {
        let mut g = st.inner.lock().unwrap();
        if g.generation != generation {
            return;
        }
        g.force_snap = true;
        if g.status.needs_premium {
            g.status.needs_premium = false;
        }
        let now = now_ms();
        let predicted = before.and_then(|mut n| {
            let pos_now = if n.playing { n.position_ms + (now - n.updated_at_ms).max(0) } else { n.position_ms };
            let (pending, pos) = match cmd {
                Command::Toggle => (Pending::new(Some(!n.playing), None, !n.playing, now), pos_now),
                Command::Seek(ms) => {
                    let ms = if n.duration_ms > 0 { (ms as i64).min(n.duration_ms) } else { ms as i64 };
                    (Pending::new(None, Some(ms), n.playing, now), ms)
                }
                // The next track isn't known yet: just poll soon.
                Command::Next | Command::Previous => return None,
            };
            if cmd == Command::Toggle {
                n.playing = !n.playing;
            }
            n.position_ms = pos.max(0);
            n.updated_at_ms = now;
            // A known jump: the UI moves straight there.
            n.sync_epoch += 1;
            g.pending = Some(pending);
            g.now = Some(n.clone());
            Some(n)
        });
        predicted
    };
    if let Some(n) = predicted {
        let _ = app.emit("remote-playing", Some(n));
    }
    emit_status(app);
    // Give the device a moment to act on the command before asking what it's doing.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        app.state::<SpotifyState>().wake.notify_one();
    });
}

// ---------------------------------------------------------------------------
// Polling

/// Returns a valid access token, refreshing it when it's about to expire.
async fn ensure_token(app: &AppHandle) -> Result<(String, u64), ApiError> {
    let (session, generation) = {
        let st = app.state::<SpotifyState>();
        let g = st.inner.lock().unwrap();
        if let Some(a) = &g.access {
            if a.expires > Instant::now() + Duration::from_secs(60) {
                return Ok((a.token.clone(), g.generation));
            }
        }
        (g.session.clone(), g.generation)
    };
    let Some(session) = session else { return Err(ApiError::Revoked) };
    let tokens = token_request(&[
        ("grant_type", "refresh_token"),
        ("refresh_token", session.refresh_token.as_str()),
        ("client_id", session.client_id.as_str()),
    ])
    .await?;
    let token = tokens.access.token.clone();
    let st = app.state::<SpotifyState>();
    let status_changed = {
        let mut g = st.inner.lock().unwrap();
        if g.generation != generation {
            return Err(ApiError::Other("Session changed.".into()));
        }
        g.access = Some(tokens.access);
        let mut status_changed = false;
        if let Some(scope) = &tokens.scope {
            let can = has_scope(Some(scope), CONTROL_SCOPE);
            let playlists = has_scope(Some(scope), PLAYLIST_SCOPE);
            status_changed = g.status.can_control != can || g.status.can_read_playlists != playlists;
            g.status.can_control = can;
            g.status.can_read_playlists = playlists;
        }
        if let Some(s) = g.session.as_mut() {
            let mut save = false;
            // Spotify may rotate the refresh token; persist the new one.
            if let Some(r) = tokens.refresh.filter(|r| *r != s.refresh_token) {
                s.refresh_token = r;
                save = true;
            }
            if tokens.scope.is_some() && tokens.scope != s.scope {
                s.scope = tokens.scope;
                save = true;
            }
            // Save while holding the lock so a concurrent Disconnect can't be undone.
            if save && keyring_save(s).is_err() {
                log::warn!("could not persist the refreshed Spotify session");
            }
        }
        status_changed
    };
    if status_changed {
        emit_status(app);
    }
    Ok((token, generation))
}

fn local_spotify_playing(app: &AppHandle) -> bool {
    app.state::<media::MediaState>().now.lock().unwrap().as_ref().is_some_and(|n| n.playing && n.is_spotify)
}

struct Poller {
    /// Session generation the caches below belong to.
    generation: u64,
    backoff: Duration,
    unauthorized: u32,
    device_checked: Option<Instant>,
    art_for: Option<String>,
    /// Origin of the estimator's monotonic time base.
    origin: Instant,
    sync: SyncEstimator,
    /// Quick follow-up polls left after a snap, so the estimate converges fast.
    quick_polls: u8,
    /// Last time quick polls were granted (at most one burst every few seconds).
    quick_granted: Option<Instant>,
}

/// After a snap, poll again this soon (a couple of times) to refine the estimate.
const QUICK_POLL: Duration = Duration::from_millis(300);
const QUICK_POLLS: u8 = 2;
const QUICK_BURST_EVERY: Duration = Duration::from_secs(5);

impl Poller {
    fn new() -> Self {
        Poller {
            generation: 0,
            backoff: Duration::from_secs(2),
            unauthorized: 0,
            device_checked: None,
            art_for: None,
            origin: Instant::now(),
            sync: SyncEstimator::default(),
            quick_polls: 0,
            quick_granted: None,
        }
    }

    /// Delay before the next poll while the remote device is playing.
    fn playing_delay(&mut self, snapped: bool, remaining_ms: Option<i64>) -> Duration {
        if snapped && self.quick_granted.is_none_or(|t| t.elapsed() >= QUICK_BURST_EVERY) {
            self.quick_granted = Some(Instant::now());
            self.quick_polls = QUICK_POLLS;
        }
        let mut d = Duration::from_millis(1000);
        if self.quick_polls > 0 {
            self.quick_polls -= 1;
            d = QUICK_POLL;
        }
        // Catch the next track promptly instead of up to a second late.
        // rem > 0 only: progress stuck at the very end must not turn into 4 polls a second.
        if let Some(rem) = remaining_ms.filter(|r| *r > 0) {
            d = d.min(Duration::from_millis((rem as u64 + 150).max(250)));
        }
        d
    }

    fn fail(&mut self) -> Duration {
        let d = self.backoff;
        self.backoff = (self.backoff * 2).min(Duration::from_secs(60));
        d
    }
}

fn clear_session(app: &AppHandle, error: String) {
    {
        let st = app.state::<SpotifyState>();
        let mut g = st.inner.lock().unwrap();
        g.session = None;
        g.access = None;
        g.now = None;
        g.art = None;
        g.generation += 1;
        g.status = Status { error: Some(error), ..Status::default() };
    }
    let _ = keyring_delete();
    emit_status(app);
    let _ = app.emit("remote-playing", None::<RemotePlaying>);
}

/// One poll. Returns how long to wait before the next one, or None to sleep until woken.
async fn tick(app: &AppHandle, p: &mut Poller) -> Option<Duration> {
    let has_session = app.state::<SpotifyState>().inner.lock().unwrap().session.is_some();
    if !has_session {
        return None;
    }
    let (token, generation) = match ensure_token(app).await {
        Ok(t) => t,
        Err(ApiError::Revoked) => {
            clear_session(app, ApiError::Revoked.message());
            return None;
        }
        Err(ApiError::RateLimited(d)) => return Some(d),
        Err(_) => return Some(p.fail()),
    };
    if p.generation != generation {
        // New sign-in since the last tick: forget per-session caches.
        p.generation = generation;
        p.art_for = None;
        p.device_checked = None;
        p.sync.reset();
    }

    // Fill in who's signed in (after a restart the session comes from Credential Manager without a name).
    let (became_connected, need_user) = {
        let st = app.state::<SpotifyState>();
        let mut g = st.inner.lock().unwrap();
        let changed = !g.status.connected;
        g.status.connected = true;
        (changed, g.status.user.is_none())
    };
    if became_connected {
        emit_status(app);
    }
    if need_user {
        if let Some(user) = fetch_user(&token).await {
            let st = app.state::<SpotifyState>();
            let mut g = st.inner.lock().unwrap();
            if g.generation == generation {
                g.status.user = Some(user);
            }
            drop(g);
            emit_status(app);
        }
    }

    // Timed with the monotonic clock: wall-clock adjustments mid-request can't skew it.
    let sent = Instant::now();
    let res = api_get_timed("/me/player/currently-playing", &token).await;
    let local = local_spotify_playing(app);

    let (body, headers_at) = match res {
        Ok(b) => {
            p.backoff = Duration::from_secs(2);
            p.unauthorized = 0;
            // A transient error (e.g. a 403 that the user has since fixed) no longer applies.
            let st = app.state::<SpotifyState>();
            let cleared = st.inner.lock().unwrap().status.error.take().is_some();
            if cleared {
                emit_status(app);
            }
            b
        }
        Err(ApiError::Unauthorized) => {
            // Token expired early or was revoked: drop it and refresh on the next tick.
            app.state::<SpotifyState>().inner.lock().unwrap().access = None;
            p.unauthorized += 1;
            return Some(if p.unauthorized <= 2 { Duration::from_millis(300) } else { p.fail() });
        }
        Err(ApiError::RateLimited(d)) => return Some(d),
        Err(e @ ApiError::Forbidden) => {
            let st = app.state::<SpotifyState>();
            st.inner.lock().unwrap().status.error = Some(e.message());
            emit_status(app);
            return Some(Duration::from_secs(60));
        }
        Err(_) => return Some(p.fail()),
    };

    let cp = body.and_then(|b| serde_json::from_slice::<CurrentlyPlaying>(&b).ok());
    let previous = app.state::<SpotifyState>().inner.lock().unwrap().now.clone();
    // `updated_at_ms` and `position_ms` are filled in from the estimator just before emitting.
    let mut next = cp.and_then(|cp| to_remote(cp, 0, previous.as_ref().and_then(|n| n.device.clone())));

    // Right after a playback command Spotify may still report the old state: wait for it
    // to catch up rather than bouncing the lyrics back.
    let force_snap = {
        let st = app.state::<SpotifyState>();
        let mut g = st.inner.lock().unwrap();
        if let Some(pending) = g.pending {
            let met = next.as_ref().is_some_and(|n| pending.met(n.playing, n.position_ms, now_ms()));
            if !met && !pending.expired(Instant::now()) {
                return Some(QUICK_POLL);
            }
            g.pending = None;
        }
        std::mem::take(&mut g.force_snap)
    };
    if force_snap {
        // A known jump: start the estimate over and refine it quickly.
        p.sync.reset();
        p.quick_granted = None;
    }

    // Progress was sampled somewhere during the request; the midpoint is the best estimate,
    // and the round trip says how uncertain that is.
    let rtt = headers_at.saturating_duration_since(sent);
    let outcome = match next.as_ref() {
        Some(n) => {
            let key = format!("{}\u{1f}{}", n.track_id, n.duration_ms);
            Some(p.sync.observe(&Sample {
                key: &key,
                playing: n.playing,
                position_ms: n.position_ms as f64,
                at_ms: mono_ms(p.origin, sent + rtt / 2),
                rtt_ms: rtt.as_secs_f64() * 1000.0,
            }))
        }
        None => {
            p.sync.reset();
            None
        }
    };
    if outcome == Some(Outcome::Rejected) {
        log::debug!("spotify: ignored a progress sample (rtt {} ms)", rtt.as_millis());
    }

    // Device name: on track change, and every 20 s otherwise.
    let track_changed = next.as_ref().map(|n| &n.track_id) != previous.as_ref().map(|n| &n.track_id);
    if next.is_some() && (track_changed || p.device_checked.is_none_or(|t| t.elapsed() > Duration::from_secs(20))) {
        p.device_checked = Some(Instant::now());
        if let Ok(device) = fetch_device(&token).await {
            if let Some(n) = next.as_mut() {
                n.device = device.clone();
            }
            let st = app.state::<SpotifyState>();
            let changed = {
                let mut g = st.inner.lock().unwrap();
                let changed = g.generation == generation && g.status.device != device;
                if changed {
                    g.status.device = device;
                }
                changed
            };
            if changed {
                emit_status(app);
            }
        }
    }
    if next.is_none() {
        let st = app.state::<SpotifyState>();
        let changed = {
            let mut g = st.inner.lock().unwrap();
            let changed = g.generation == generation && g.status.device.is_some();
            if changed {
                g.status.device = None;
            }
            changed
        };
        if changed {
            emit_status(app);
        }
    }

    // Cover art: fetch the bytes once per track, so the webview never loads remote URLs.
    let art_job = next.as_ref().and_then(|n| {
        let key = media::track_key_of(&n.title, &n.artist);
        (p.art_for.as_deref() != Some(key.as_str())).then(|| (key, n.art_url.clone()))
    });
    let playing = next.as_ref().is_some_and(|n| n.playing);
    let idle = next.is_none();
    // Stamp with the estimate for right now, after any slow device lookup above.
    let mut remaining_ms = None;
    if let Some(n) = next.as_mut() {
        let pos = p.sync.position_at(mono_ms(p.origin, Instant::now())).round() as i64;
        n.updated_at_ms = now_ms();
        n.position_ms = if n.duration_ms > 0 { pos.clamp(0, n.duration_ms) } else { pos.max(0) };
        n.sync_epoch = p.sync.epoch;
        if n.duration_ms > 0 {
            remaining_ms = Some(n.duration_ms - n.position_ms);
        }
    }
    // A playback command landed during the awaits above: keep its predicted state.
    if app.state::<SpotifyState>().inner.lock().unwrap().pending.is_some() {
        return Some(QUICK_POLL);
    }
    set_now(app, generation, next);

    if let Some((key, url)) = art_job {
        p.art_for = Some(key.clone());
        if let Some(data_url) = match url {
            Some(u) => fetch_art(&u).await,
            None => None,
        } {
            let art = Art { key, data_url };
            let st = app.state::<SpotifyState>();
            let ok = {
                let mut g = st.inner.lock().unwrap();
                let ok = g.generation == generation;
                if ok {
                    g.art = Some(art.clone());
                }
                ok
            };
            if ok {
                let _ = app.emit("remote-art", art);
            }
        }
    }

    Some(if local {
        // The laptop's own Spotify wins anyway; just keep the remote state roughly fresh.
        Duration::from_secs(5)
    } else if playing {
        p.playing_delay(outcome == Some(Outcome::Snap), remaining_ms)
    } else if idle {
        Duration::from_secs(5)
    } else {
        Duration::from_secs(4)
    })
}

pub fn spawn(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        if let Some(stored) = tauri::async_runtime::spawn_blocking(keyring_load).await.ok().flatten() {
            let st = app.state::<SpotifyState>();
            let mut g = st.inner.lock().unwrap();
            g.status.can_control = has_scope(stored.scope.as_deref(), CONTROL_SCOPE);
            g.status.can_read_playlists = has_scope(stored.scope.as_deref(), PLAYLIST_SCOPE);
            g.session = Some(stored);
            g.status.connected = true;
        }
        emit_status(&app);

        let mut p = Poller::new();
        loop {
            let wait = tick(&app, &mut p).await;
            let st = app.state::<SpotifyState>();
            match wait {
                Some(d) => {
                    tokio::select! {
                        _ = tokio::time::sleep(d) => {}
                        _ = st.wake.notified() => {}
                    }
                }
                None => {
                    p.art_for = None;
                    p.device_checked = None;
                    st.wake.notified().await;
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_matches_rfc7636_example() {
        assert_eq!(
            pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn callback_checks_state() {
        let ok = reqwest::Url::parse("http://127.0.0.1/callback?code=abc&state=xyz").unwrap();
        assert_eq!(check_callback(&ok, "xyz").unwrap(), "abc");
        assert!(check_callback(&ok, "other").is_err());
        let denied = reqwest::Url::parse("http://127.0.0.1/callback?error=access_denied&state=xyz").unwrap();
        assert!(check_callback(&denied, "xyz").is_err());
    }

    #[test]
    fn scope_parsing() {
        assert!(has_scope(Some("user-read-currently-playing user-modify-playback-state"), CONTROL_SCOPE));
        assert!(has_scope(Some("  user-modify-playback-state  "), CONTROL_SCOPE));
        assert!(!has_scope(Some("user-read-currently-playing user-read-playback-state"), CONTROL_SCOPE));
        assert!(!has_scope(Some("user-modify-playback-statex"), CONTROL_SCOPE));
        assert!(!has_scope(Some(""), CONTROL_SCOPE));
        assert!(!has_scope(None, CONTROL_SCOPE));
        assert!(SCOPES.split(' ').any(|s| s == CONTROL_SCOPE), "sign-in asks for control");
    }

    #[test]
    fn stored_session_without_scope_still_loads() {
        let old: Stored = serde_json::from_str(r#"{"client_id":"a","refresh_token":"b"}"#).unwrap();
        assert!(old.scope.is_none());
        assert!(!has_scope(old.scope.as_deref(), CONTROL_SCOPE), "old sessions must reconnect");
        let new = Stored { scope: Some(SCOPES.into()), ..old };
        let back: Stored = serde_json::from_str(&serde_json::to_string(&new).unwrap()).unwrap();
        assert!(has_scope(back.scope.as_deref(), CONTROL_SCOPE));
    }

    #[test]
    fn maps_command_errors() {
        let premium = br#"{"error":{"status":403,"message":"Player command failed: Premium required","reason":"PREMIUM_REQUIRED"}}"#;
        assert_eq!(command_error(403, premium), CommandError::PremiumRequired);
        let scope = br#"{"error":{"status":403,"message":"Insufficient client scope"}}"#;
        assert_eq!(command_error(403, scope), CommandError::MissingScope);
        let device = br#"{"error":{"status":404,"message":"Player command failed: No active device found","reason":"NO_ACTIVE_DEVICE"}}"#;
        assert_eq!(command_error(404, device), CommandError::NoActiveDevice);
        let vol = br#"{"error":{"status":403,"message":"Player command failed: Cannot control device volume","reason":"VOLUME_CONTROL_DISALLOW"}}"#;
        assert_eq!(command_error(403, vol), CommandError::VolumeDisallowed);
        assert_eq!(command_error(403, b"not json"), CommandError::Forbidden);
        assert_eq!(command_error(401, b""), CommandError::Unauthorized);
        assert_eq!(command_error(429, b""), CommandError::RateLimited);
        assert!(matches!(command_error(502, b""), CommandError::Other(_)));
    }

    #[test]
    fn command_requests() {
        use reqwest::Method;
        assert_eq!(command_request(Command::Toggle, true), (Method::PUT, "/me/player/pause".into()));
        assert_eq!(command_request(Command::Toggle, false), (Method::PUT, "/me/player/play".into()));
        assert_eq!(command_request(Command::Next, true), (Method::POST, "/me/player/next".into()));
        assert_eq!(command_request(Command::Previous, true), (Method::POST, "/me/player/previous".into()));
        assert_eq!(command_request(Command::Seek(61_234), true), (Method::PUT, "/me/player/seek?position_ms=61234".into()));
    }

    #[test]
    fn reads_device_volume() {
        let parse = |json: &str| device_volume(serde_json::from_str::<PlayerObj>(json).unwrap().device);
        assert_eq!(parse(r#"{"device":{"name":"Phone","volume_percent":64,"supports_volume":true}}"#), Ok(64));
        assert_eq!(parse(r#"{"device":{"name":"Phone","volume_percent":0}}"#), Ok(0));
        assert_eq!(parse(r#"{"device":{"name":"iPhone","volume_percent":100,"supports_volume":false}}"#), Err(NO_VOLUME_MSG));
        assert_eq!(parse(r#"{"device":{"name":"Speaker","volume_percent":null}}"#), Err(NO_VOLUME_MSG));
        assert_eq!(parse(r#"{"device":{"name":"Odd","volume_percent":140}}"#), Err(NO_VOLUME_MSG));
        assert_eq!(parse(r#"{"device":null}"#), Err(NO_DEVICE_MSG));
        assert_eq!(parse(r#"{}"#), Err(NO_DEVICE_MSG));
    }

    #[test]
    fn art_hosts() {
        assert!(valid_art_url("https://i.scdn.co/image/ab67616d0000b273"));
        assert!(!valid_art_url("http://i.scdn.co/image/x"));
        assert!(!valid_art_url("https://evil.example/i.scdn.co"));
        assert!(!valid_art_url("https://i.scdn.co.evil.example/x"));
    }

    #[test]
    fn parses_currently_playing() {
        let json = r#"{"is_playing":true,"progress_ms":5000,"currently_playing_type":"track",
          "item":{"id":"4uLU6hMCjMI75M1A2tKUQC","name":"Song\u0007","duration_ms":200000,"type":"track",
          "artists":[{"name":"A"},{"name":"B"}],
          "album":{"name":"Al","images":[{"url":"https://i.scdn.co/image/small","width":64,"height":64},
                                          {"url":"https://i.scdn.co/image/big","width":640,"height":640}]}}}"#;
        let cp: CurrentlyPlaying = serde_json::from_str(json).unwrap();
        let r = to_remote(cp, 1000, None).unwrap();
        assert_eq!(r.title, "Song");
        assert_eq!(r.artist, "A, B");
        assert_eq!(r.art_url.as_deref(), Some("https://i.scdn.co/image/big"));
        assert_eq!(r.position_ms, 5000);
        let ad: CurrentlyPlaying = serde_json::from_str(r#"{"is_playing":true,"currently_playing_type":"ad","item":null}"#).unwrap();
        assert!(to_remote(ad, 0, None).is_none());
    }

    fn sample(key: &str, playing: bool, position_ms: f64, at_ms: f64, rtt_ms: f64) -> Sample<'_> {
        Sample { key, playing, position_ms, at_ms, rtt_ms }
    }

    /// Deterministic pseudo-random noise in [-1, 1].
    fn noise(i: u64) -> f64 {
        let x = i.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407) >> 33;
        (x % 2001) as f64 / 1000.0 - 1.0
    }

    #[test]
    fn first_sample_track_change_and_play_pause_snap() {
        let mut e = SyncEstimator::default();
        assert_eq!(e.observe(&sample("a", true, 10_000.0, 1_000.0, 100.0)), Outcome::Snap);
        assert_eq!(e.epoch, 1);
        assert!((e.position_at(2_000.0) - 11_000.0).abs() < 1e-6);
        assert_eq!(e.observe(&sample("b", true, 0.0, 2_000.0, 100.0)), Outcome::Snap);
        assert_eq!(e.observe(&sample("b", false, 1_000.0, 3_000.0, 100.0)), Outcome::Snap);
        assert_eq!(e.position_at(9_000.0), 1_000.0);
        assert_eq!(e.observe(&sample("b", false, 1_000.0, 4_000.0, 100.0)), Outcome::Paused);
        // Scrubbed while paused.
        assert_eq!(e.observe(&sample("b", false, 5_000.0, 5_000.0, 100.0)), Outcome::Snap);
        assert_eq!(e.observe(&sample("b", true, 5_000.0, 6_000.0, 100.0)), Outcome::Snap);
        assert_eq!(e.epoch, 5);
    }

    #[test]
    fn small_errors_are_corrected_gradually_not_ignored() {
        let mut e = SyncEstimator::default();
        e.observe(&sample("a", true, 10_000.0, 0.0, 100.0));
        // The true stream is 300 ms ahead of the first sample (e.g. it was a lucky/unlucky one).
        let truth = |t: f64| 10_300.0 + t;
        let mut last_err = f64::MAX;
        for i in 1..=30 {
            let t = i as f64 * 1000.0;
            let out = e.observe(&sample("a", true, truth(t), t, 100.0));
            assert_ne!(out, Outcome::Snap, "300 ms of drift must not snap");
            let err = (truth(t) - e.position_at(t)).abs();
            assert!(err <= last_err + 1e-6, "error should shrink: {err} after {last_err}");
            last_err = err;
        }
        // The old code ignored anything under 750 ms forever; now it converges.
        assert!(last_err < 20.0, "converged to within 20 ms, got {last_err}");
        assert_eq!(e.epoch, 1);
    }

    #[test]
    fn big_error_and_backward_seek_snap() {
        let mut e = SyncEstimator::default();
        e.observe(&sample("a", true, 10_000.0, 0.0, 100.0));
        // Jumped ahead 5 s.
        assert_eq!(e.observe(&sample("a", true, 16_000.0, 1_000.0, 100.0)), Outcome::Snap);
        assert!((e.position_at(1_000.0) - 16_000.0).abs() < 1e-6);
        // Scrubbed back 1 s: backwards jumps snap at a lower threshold.
        assert_eq!(e.observe(&sample("a", true, 16_000.0, 2_000.0, 100.0)), Outcome::Snap);
        assert!((e.position_at(2_000.0) - 16_000.0).abs() < 1e-6);
    }

    #[test]
    fn slow_requests_are_downweighted_or_rejected() {
        let mut e = SyncEstimator::default();
        let truth = |t: f64| 50_000.0 + t;
        let mut t = 0.0;
        for i in 0..20 {
            t = i as f64 * 1000.0;
            // Fast requests with ±40 ms of noise.
            e.observe(&sample("a", true, truth(t) + 40.0 * noise(i), t, 80.0));
        }
        let before = e.position_at(t) - truth(t);
        assert!(before.abs() < 40.0);

        // A 2 s request whose midpoint guess is 700 ms off: within its own uncertainty, so it
        // must not snap, and it must barely move a well-settled estimate.
        t += 1000.0;
        let out = e.observe(&sample("a", true, truth(t) + 700.0, t, 2_000.0));
        assert_ne!(out, Outcome::Snap);
        assert!((e.position_at(t) - truth(t)).abs() < 80.0, "slow sample moved the estimate too much");

        // Way too slow to be useful at all.
        t += 1000.0;
        assert_eq!(e.observe(&sample("a", true, truth(t) + 1_000.0, t, 3_000.0)), Outcome::Rejected);

        // A single fast but wild sample (400 ms off) is rejected as an outlier...
        t += 1000.0;
        assert_eq!(e.observe(&sample("a", true, truth(t) + 400.0, t, 80.0)), Outcome::Rejected);
        assert!((e.position_at(t) - truth(t)).abs() < 80.0);
        // ...and a normal one afterwards is accepted.
        t += 1000.0;
        assert_eq!(e.observe(&sample("a", true, truth(t), t, 80.0)), Outcome::Corrected);
    }

    #[test]
    fn persistent_shift_is_accepted_after_two_outliers() {
        let mut e = SyncEstimator::default();
        let mut t = 0.0;
        for i in 0..20 {
            t = i as f64 * 1000.0;
            e.observe(&sample("a", true, 1_000.0 + t, t, 80.0));
        }
        // The remote stream really shifted by +500 ms (e.g. the phone caught up after a stall).
        t += 1000.0;
        assert_eq!(e.observe(&sample("a", true, 1_500.0 + t, t, 80.0)), Outcome::Rejected);
        t += 1000.0;
        assert_eq!(e.observe(&sample("a", true, 1_500.0 + t, t, 80.0)), Outcome::Corrected);
        assert!((e.position_at(t) - (1_500.0 + t)).abs() < 100.0);
        assert_eq!(e.epoch, 1, "a shift under the snap threshold is corrected, not snapped");
    }

    #[test]
    fn emits_small_corrections() {
        let base = RemotePlaying {
            track_id: "x".into(),
            title: "t".into(),
            artist: "a".into(),
            album: String::new(),
            art_url: None,
            duration_ms: 200_000,
            position_ms: 10_000,
            updated_at_ms: 1_000_000,
            playing: true,
            device: None,
            sync_epoch: 1,
        };
        let moved = |dt: i64, dp: i64| RemotePlaying { position_ms: 10_000 + dt + dp, updated_at_ms: 1_000_000 + dt, ..base.clone() };
        assert!(!meaningfully_changed(&Some(base.clone()), &Some(moved(1000, 5))));
        assert!(meaningfully_changed(&Some(base.clone()), &Some(moved(1000, 40))));
        assert!(meaningfully_changed(&Some(base.clone()), &Some(RemotePlaying { sync_epoch: 2, ..moved(1000, 0) })));
    }

    #[test]
    fn quick_polls_after_snap_then_normal() {
        let mut p = Poller::new();
        assert_eq!(p.playing_delay(true, None), QUICK_POLL);
        assert_eq!(p.playing_delay(false, None), QUICK_POLL);
        assert_eq!(p.playing_delay(false, None), Duration::from_secs(1));
        // Another snap right away doesn't grant another burst.
        assert_eq!(p.playing_delay(true, None), Duration::from_secs(1));
        // Near the end of a track, poll right after it should end.
        assert_eq!(p.playing_delay(false, Some(400)), Duration::from_millis(550));
    }
}
