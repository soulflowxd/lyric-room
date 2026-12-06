//! Optional "remote" source: what Spotify is playing on another device (a phone, a
//! speaker), read from the official Spotify Web API.
//!
//! - Sign-in is OAuth 2.0 Authorization Code with PKCE, using the user's own Spotify
//!   developer app (Client ID only, no client secret).
//! - The redirect lands on a one-shot listener bound to 127.0.0.1 only.
//! - The refresh token lives in Windows Credential Manager (via `keyring`). The access
//!   token is kept in memory only. Tokens are never logged or sent to the webview.
//! - Only accounts.spotify.com, api.spotify.com and Spotify's image CDN are contacted.

use crate::media::{self, Art};
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, Notify};

pub const REDIRECT_PORT: u16 = 43821;
pub const REDIRECT_URI: &str = "http://127.0.0.1:43821/callback";
const SCOPES: &str = "user-read-currently-playing user-read-playback-state";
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
    /// Position at `updated_at_ms`. The UI extrapolates while `playing`.
    pub position_ms: i64,
    /// Unix ms, estimated as the midpoint of the request (adjusts for latency).
    pub updated_at_ms: i64,
    pub playing: bool,
    pub device: Option<String>,
}

#[derive(Serialize, Clone, Default, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub connected: bool,
    pub connecting: bool,
    pub user: Option<String>,
    pub device: Option<String>,
    pub error: Option<String>,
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

/// Like media.rs, but with a looser position threshold: Web API progress jitters by a few hundred ms.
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
            {
                return true;
            }
            let expected = if a.playing {
                a.position_ms + (b.updated_at_ms - a.updated_at_ms)
            } else {
                a.position_ms
            };
            (b.position_ms - expected).abs() > 750
        }
        _ => true,
    }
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
// Credential Manager

fn keyring_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(|_| "Windows Credential Manager is unavailable.".to_string())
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
        .map_err(|_| "Couldn't save the sign-in to Windows Credential Manager.".to_string())
}

fn keyring_delete() -> Result<(), String> {
    match keyring_entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("Couldn't remove the sign-in from Windows Credential Manager.".into()),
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
    if let Some(scope) = &t.scope {
        if !scope.split(' ').any(|s| s == "user-read-currently-playing") {
            return Err(ApiError::Other("Spotify didn't grant permission to read what's playing.".into()));
        }
    }
    let refresh = match t.refresh_token {
        Some(r) if valid_token(&r) => Some(r),
        Some(_) => return Err(ApiError::Other("Unexpected reply from Spotify.".into())),
        None => None,
    };
    let secs = t.expires_in.clamp(60, 86_400) as u64;
    Ok(Tokens { access: Access { token: t.access_token, expires: Instant::now() + Duration::from_secs(secs) }, refresh })
}

/// GET a Web API path. `Ok(None)` = 204 No Content.
async fn api_get(path: &str, token: &str) -> Result<Option<Vec<u8>>, ApiError> {
    let resp = client().get(format!("{API}{path}")).bearer_auth(token).send().await.map_err(net_err)?;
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
    let stored = Stored { client_id: client_id.to_string(), refresh_token: refresh };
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
        g.status = Status { connected: true, connecting: true, user, device: None, error: None };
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
    let rotated = {
        let mut g = st.inner.lock().unwrap();
        if g.generation != generation {
            return Err(ApiError::Other("Session changed.".into()));
        }
        g.access = Some(tokens.access);
        match (tokens.refresh, g.session.as_mut()) {
            // Spotify may rotate the refresh token; persist the new one.
            (Some(r), Some(s)) if r != s.refresh_token => {
                s.refresh_token = r;
                // Save while holding the lock so a concurrent Disconnect can't be undone.
                if keyring_save(s).is_err() {
                    log::warn!("could not persist rotated Spotify refresh token");
                }
                None::<Stored>
            }
            _ => None,
        }
    };
    if let Some(s) = rotated {
        if keyring_save(&s).is_err() {
            log::warn!("could not persist rotated Spotify refresh token");
        }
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
}

impl Poller {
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

    let t0 = now_ms();
    let res = api_get("/me/player/currently-playing", &token).await;
    let t1 = now_ms();
    let local = local_spotify_playing(app);

    let body = match res {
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
    // Progress was sampled somewhere during the request; the midpoint is the best estimate.
    let mut next = cp.and_then(|cp| to_remote(cp, t0 + (t1 - t0) / 2, previous.as_ref().and_then(|n| n.device.clone())));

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
        Duration::from_millis(1000)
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
            g.session = Some(stored);
            g.status.connected = true;
        }
        emit_status(&app);

        let mut p = Poller { generation: 0, backoff: Duration::from_secs(2), unauthorized: 0, device_checked: None, art_for: None };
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
}
