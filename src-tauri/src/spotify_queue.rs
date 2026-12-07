//! Queue panel: read Spotify's playback queue, add songs to it, and find songs to add (search
//! and the user's own playlists). Same Web API session and rules as the rest of `spotify`:
//! tokens stay here, the webview only gets cleaned-up text and image URLs it must pass back
//! to `spotify_thumb` (its CSP blocks remote images).
//!
//! Spotify's Web API has no way to remove or reorder queue items; the UI handles "remove" by
//! skipping the song when it comes up.

use super::{
    api_get, clean_text, emit_status, ensure_token, fetch_art, send_command, valid_art_url, valid_track_id, ApiError, SpotifyState,
    RECONNECT_MSG,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// Spotify caps search pages at 10 (Feb 2026), and offset + limit at 1000.
const SEARCH_LIMIT: u32 = 10;
const SEARCH_MAX_OFFSET: u32 = 1000 - SEARCH_LIMIT;
const PAGE_LIMIT: u32 = 50;
const MAX_OFFSET: u32 = 100_000;
const MAX_QUERY: usize = 200;
const MAX_ITEMS: usize = 100;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QueueItem {
    uri: String,
    id: String,
    title: String,
    artist: String,
    duration_ms: i64,
    thumb_url: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct QueueView {
    current: Option<QueueItem>,
    items: Vec<QueueItem>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistInfo {
    id: String,
    name: String,
    owner: String,
    total: Option<u32>,
    thumb_url: Option<String>,
}

#[derive(Serialize, Debug)]
pub struct Page<T> {
    items: Vec<T>,
    /// Offset of the next page, or null when there is none.
    next: Option<u32>,
}

// Web API shapes. Everything optional: we validate rather than trust.

#[derive(Deserialize)]
struct Image {
    url: Option<String>,
    width: Option<i64>,
}

#[derive(Deserialize)]
struct Named {
    name: Option<String>,
}

#[derive(Deserialize)]
struct Album {
    images: Option<Vec<Image>>,
}

#[derive(Deserialize)]
struct Show {
    name: Option<String>,
    images: Option<Vec<Image>>,
}

/// A track or a podcast episode.
#[derive(Deserialize)]
struct ApiItem {
    id: Option<String>,
    name: Option<String>,
    duration_ms: Option<i64>,
    artists: Option<Vec<Named>>,
    album: Option<Album>,
    /// Episodes: their own images and the show they belong to.
    images: Option<Vec<Image>>,
    show: Option<Show>,
    #[serde(rename = "type")]
    kind: Option<String>,
    is_local: Option<bool>,
}

#[derive(Deserialize)]
struct QueueReply {
    currently_playing: Option<ApiItem>,
    queue: Option<Vec<Option<ApiItem>>>,
}

#[derive(Deserialize)]
struct Paging<T> {
    items: Option<Vec<Option<T>>>,
    next: Option<String>,
    offset: Option<u32>,
    limit: Option<u32>,
}

#[derive(Deserialize)]
struct SearchReply {
    tracks: Option<Paging<ApiItem>>,
}

/// One playlist entry. Feb 2026 renamed `track` to `item`; older replies still use `track`.
#[derive(Deserialize)]
struct PlaylistEntry {
    item: Option<ApiItem>,
    track: Option<ApiItem>,
}

#[derive(Deserialize)]
struct Owner {
    display_name: Option<String>,
    id: Option<String>,
}

#[derive(Deserialize)]
struct Count {
    total: Option<u32>,
}

/// Feb 2026 renamed the `tracks` summary to `items`; accept either.
#[derive(Deserialize)]
struct ApiPlaylist {
    id: Option<String>,
    name: Option<String>,
    owner: Option<Owner>,
    images: Option<Vec<Image>>,
    items: Option<Count>,
    tracks: Option<Count>,
}

const DAY_MS: i64 = 24 * 3600 * 1000;

/// The smallest image at least 64px wide (sharp in a 40px row on a 2× screen), else the largest.
fn pick_thumb(images: Option<Vec<Image>>) -> Option<String> {
    let mut ok: Vec<(i64, String)> = images
        .unwrap_or_default()
        .into_iter()
        .filter_map(|i| {
            let url = i.url?;
            valid_art_url(&url).then(|| (i.width.unwrap_or(0).max(0), url))
        })
        .collect();
    ok.sort_by_key(|(w, _)| *w);
    let big_enough = ok.iter().position(|(w, _)| *w >= 64);
    match big_enough {
        Some(i) => Some(ok.swap_remove(i).1),
        None => ok.pop().map(|(_, u)| u),
    }
}

/// Our shape for a track or episode, or None for local files, ads and junk.
fn to_item(a: ApiItem) -> Option<QueueItem> {
    if a.is_local == Some(true) {
        return None;
    }
    let kind = match a.kind.as_deref() {
        Some("track") | None => "track",
        Some("episode") => "episode",
        Some(_) => return None,
    };
    let id = a.id.filter(|id| valid_track_id(id))?;
    let title = clean_text(a.name.as_deref());
    if title.is_empty() {
        return None;
    }
    let (artist, images) = if kind == "episode" {
        let show = a.show;
        let name = clean_text(show.as_ref().and_then(|s| s.name.as_deref()));
        let images = a.images.or_else(|| show.and_then(|s| s.images));
        (name, images)
    } else {
        let artist = a
            .artists
            .unwrap_or_default()
            .iter()
            .map(|n| clean_text(n.name.as_deref()))
            .filter(|n| !n.is_empty())
            .take(10)
            .collect::<Vec<_>>()
            .join(", ");
        (artist, a.album.and_then(|al| al.images))
    };
    Some(QueueItem {
        uri: format!("spotify:{kind}:{id}"),
        id,
        title,
        artist,
        duration_ms: a.duration_ms.unwrap_or(0).clamp(0, DAY_MS),
        thumb_url: pick_thumb(images),
    })
}

fn to_playlist(p: ApiPlaylist) -> Option<PlaylistInfo> {
    let id = p.id.filter(|id| valid_track_id(id))?;
    let name = clean_text(p.name.as_deref());
    let owner = p
        .owner
        .map(|o| {
            let n = clean_text(o.display_name.as_deref());
            if n.is_empty() { clean_text(o.id.as_deref()) } else { n }
        })
        .unwrap_or_default();
    Some(PlaylistInfo {
        id,
        name: if name.is_empty() { "Untitled playlist".into() } else { name },
        owner,
        total: p.items.or(p.tracks).and_then(|c| c.total),
        thumb_url: pick_thumb(p.images),
    })
}

/// Offset of the next page from a paging object, if Spotify says there is one.
fn next_offset<T>(p: &Paging<T>, asked_offset: u32, asked_limit: u32, max: u32) -> Option<u32> {
    p.next.as_ref()?;
    let offset = p.offset.unwrap_or(asked_offset);
    let limit = p.limit.unwrap_or(asked_limit).max(1);
    let next = offset.checked_add(limit)?;
    (next <= max).then_some(next)
}

/// `spotify:track:<id>` or `spotify:episode:<id>` only.
fn valid_uri(uri: &str) -> bool {
    let rest = uri.strip_prefix("spotify:track:").or_else(|| uri.strip_prefix("spotify:episode:"));
    rest.is_some_and(valid_track_id)
}

/// Search text: no control characters, bounded, not blank.
fn clean_query(q: &str) -> Option<String> {
    let q: String = q.chars().filter(|c| !c.is_control()).take(MAX_QUERY).collect();
    let q = q.trim().to_string();
    (!q.is_empty()).then_some(q)
}

/// A query string with each value percent-encoded.
fn query(pairs: &[(&str, &str)]) -> String {
    let mut u = reqwest::Url::parse("https://x.invalid/").expect("static URL");
    u.query_pairs_mut().extend_pairs(pairs);
    u.query().unwrap_or_default().to_string()
}

/// GET with the session's token, refreshing once if it expired early. `Ok(None)` = 204.
async fn read(app: &AppHandle, path: &str) -> Result<Option<Vec<u8>>, ApiError> {
    if app.state::<SpotifyState>().inner.lock().unwrap().session.is_none() {
        return Err(ApiError::Other("Connect Spotify first.".into()));
    }
    let mut retried = false;
    loop {
        let (token, _) = ensure_token(app).await?;
        match api_get(path, &token).await {
            Err(ApiError::Unauthorized) if !retried => {
                app.state::<SpotifyState>().inner.lock().unwrap().access = None;
                retried = true;
            }
            Err(ApiError::Revoked) => {
                // Let the poller notice now and sign out properly (it owns that).
                app.state::<SpotifyState>().wake.notify_one();
                return Err(ApiError::Revoked);
            }
            other => return other,
        }
    }
}

fn parse<T: for<'de> Deserialize<'de>>(body: &[u8]) -> Result<T, String> {
    serde_json::from_slice(body).map_err(|_| "Unexpected reply from Spotify.".to_string())
}

#[tauri::command]
pub async fn spotify_queue(app: AppHandle) -> Result<QueueView, String> {
    let Some(body) = read(&app, "/me/player/queue").await.map_err(|e| e.message())? else {
        return Ok(QueueView { current: None, items: Vec::new() });
    };
    let r: QueueReply = parse(&body)?;
    Ok(QueueView {
        current: r.currently_playing.and_then(to_item),
        items: r.queue.unwrap_or_default().into_iter().flatten().filter_map(to_item).take(MAX_ITEMS).collect(),
    })
}

#[tauri::command]
pub async fn spotify_queue_add(app: AppHandle, uri: String) -> Result<(), String> {
    if !valid_uri(&uri) {
        return Err("That isn't a Spotify song.".into());
    }
    let (has_session, can_control) = {
        let st = app.state::<SpotifyState>();
        let g = st.inner.lock().unwrap();
        (g.session.is_some(), g.status.can_control)
    };
    if !has_session {
        return Err("Connect Spotify first.".into());
    }
    if !can_control {
        return Err(RECONNECT_MSG.into());
    }
    let path = format!("/me/player/queue?{}", query(&[("uri", &uri)]));
    let generation = send_command(&app, reqwest::Method::POST, &path).await?;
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
        emit_status(&app);
    }
    Ok(())
}

#[tauri::command]
pub async fn spotify_search(app: AppHandle, query_text: String, offset: Option<u32>) -> Result<Page<QueueItem>, String> {
    let Some(q) = clean_query(&query_text) else {
        return Ok(Page { items: Vec::new(), next: None });
    };
    let offset = offset.unwrap_or(0).min(SEARCH_MAX_OFFSET);
    let (limit, off) = (SEARCH_LIMIT.to_string(), offset.to_string());
    let path = format!("/search?{}", query(&[("q", &q), ("type", "track"), ("limit", &limit), ("offset", &off)]));
    let Some(body) = read(&app, &path).await.map_err(|e| e.message())? else {
        return Ok(Page { items: Vec::new(), next: None });
    };
    let r: SearchReply = parse(&body)?;
    let Some(tracks) = r.tracks else { return Ok(Page { items: Vec::new(), next: None }) };
    let next = next_offset(&tracks, offset, SEARCH_LIMIT, SEARCH_MAX_OFFSET);
    let items = tracks.items.unwrap_or_default().into_iter().flatten().filter_map(to_item).collect();
    Ok(Page { items, next })
}

fn playlists_allowed(app: &AppHandle) -> Result<(), String> {
    let can = app.state::<SpotifyState>().inner.lock().unwrap().status.can_read_playlists;
    if can { Ok(()) } else { Err("Reconnect Spotify to browse your playlists.".into()) }
}

#[tauri::command]
pub async fn spotify_playlists(app: AppHandle, offset: Option<u32>) -> Result<Page<PlaylistInfo>, String> {
    playlists_allowed(&app)?;
    let offset = offset.unwrap_or(0).min(MAX_OFFSET);
    let path = format!("/me/playlists?limit={PAGE_LIMIT}&offset={offset}");
    let Some(body) = read(&app, &path).await.map_err(|e| e.message())? else {
        return Ok(Page { items: Vec::new(), next: None });
    };
    let r: Paging<ApiPlaylist> = parse(&body)?;
    let next = next_offset(&r, offset, PAGE_LIMIT, MAX_OFFSET);
    let items = r.items.unwrap_or_default().into_iter().flatten().filter_map(to_playlist).collect();
    Ok(Page { items, next })
}

#[tauri::command]
pub async fn spotify_playlist_items(app: AppHandle, id: String, offset: Option<u32>) -> Result<Page<QueueItem>, String> {
    playlists_allowed(&app)?;
    if !valid_track_id(&id) {
        return Err("That isn't a Spotify playlist.".into());
    }
    let offset = offset.unwrap_or(0).min(MAX_OFFSET);
    let path = format!("/playlists/{id}/items?limit={PAGE_LIMIT}&offset={offset}&additional_types=track%2Cepisode&market=from_token");
    let body = match read(&app, &path).await {
        Ok(Some(b)) => b,
        Ok(None) => return Ok(Page { items: Vec::new(), next: None }),
        // Since Feb 2026 apps may only open playlists the user owns or collaborates on.
        Err(ApiError::Forbidden) => {
            return Err("Spotify only lets apps open playlists you made or collaborate on.".into())
        }
        Err(e) => return Err(e.message()),
    };
    let r: Paging<PlaylistEntry> = parse(&body)?;
    let next = next_offset(&r, offset, PAGE_LIMIT, MAX_OFFSET);
    let items = r
        .items
        .unwrap_or_default()
        .into_iter()
        .flatten()
        .filter_map(|e| e.item.or(e.track))
        .filter_map(to_item)
        .collect();
    Ok(Page { items, next })
}

/// A cover from Spotify's image CDN as a data: URL (the webview may not load remote images).
#[tauri::command]
pub async fn spotify_thumb(url: String) -> Option<String> {
    fetch_art(&url).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(json: &str) -> Option<QueueItem> {
        to_item(serde_json::from_str(json).unwrap())
    }

    #[test]
    fn uris() {
        assert!(valid_uri("spotify:track:4uLU6hMCjMI75M1A2tKUQC"));
        assert!(valid_uri("spotify:episode:512ojhOuo1ktJprKbVcKyQ"));
        assert!(!valid_uri("spotify:playlist:37i9dQZF1DXcBWIGoYBM5M"));
        assert!(!valid_uri("spotify:track:"));
        assert!(!valid_uri("spotify:track:abc&uri=x"));
        assert!(!valid_uri("https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC"));
    }

    #[test]
    fn query_is_encoded() {
        let q = query(&[("q", "AC/DC & friends #1"), ("type", "track")]);
        assert_eq!(q, "q=AC%2FDC+%26+friends+%231&type=track");
        assert_eq!(query(&[("uri", "spotify:track:abc")]), "uri=spotify%3Atrack%3Aabc");
    }

    #[test]
    fn queries_are_cleaned() {
        assert_eq!(clean_query("  hello\nworld  ").as_deref(), Some("helloworld"));
        assert_eq!(clean_query("   "), None);
        assert_eq!(clean_query(&"a".repeat(500)).map(|s| s.len()), Some(MAX_QUERY));
    }

    #[test]
    fn tracks_and_episodes() {
        let t = track(r#"{"id":"abc123","name":"Song","duration_ms":200000,"type":"track",
            "artists":[{"name":"A"},{"name":"B"}],
            "album":{"images":[{"url":"https://i.scdn.co/image/big","width":640},{"url":"https://i.scdn.co/image/mid","width":300},{"url":"https://i.scdn.co/image/small","width":64}]}}"#)
        .unwrap();
        assert_eq!(t.uri, "spotify:track:abc123");
        assert_eq!(t.artist, "A, B");
        assert_eq!(t.thumb_url.as_deref(), Some("https://i.scdn.co/image/small"));

        let e = track(r#"{"id":"ep1","name":"Episode","type":"episode","show":{"name":"Show"},
            "images":[{"url":"https://i.scdn.co/image/ep","width":300}]}"#)
        .unwrap();
        assert_eq!(e.uri, "spotify:episode:ep1");
        assert_eq!(e.artist, "Show");
        assert_eq!(e.thumb_url.as_deref(), Some("https://i.scdn.co/image/ep"));

        // Local files, ads, unknown types and images off Spotify's CDN.
        assert!(track(r#"{"id":"x","name":"Local","is_local":true}"#).is_none());
        assert!(track(r#"{"id":"x","name":"Ad","type":"ad"}"#).is_none());
        assert!(track(r#"{"name":"No id"}"#).is_none());
        let off_cdn = track(r#"{"id":"x","name":"S","album":{"images":[{"url":"https://evil.example/a.jpg","width":64}]}}"#);
        assert_eq!(off_cdn.unwrap().thumb_url, None);
    }

    #[test]
    fn playlist_entries_old_and_new_shape() {
        let page: Paging<PlaylistEntry> = serde_json::from_str(
            r#"{"items":[{"item":{"id":"a","name":"New"}},{"track":{"id":"b","name":"Old"}},null,{"item":null}],
                "next":"https://api.spotify.com/v1/...","offset":0,"limit":50}"#,
        )
        .unwrap();
        assert_eq!(next_offset(&page, 0, 50, MAX_OFFSET), Some(50));
        let titles: Vec<_> = page
            .items
            .unwrap()
            .into_iter()
            .flatten()
            .filter_map(|e| e.item.or(e.track))
            .filter_map(to_item)
            .map(|i| i.title)
            .collect();
        assert_eq!(titles, ["New", "Old"]);
    }

    #[test]
    fn paging_stops() {
        let last: Paging<ApiItem> = serde_json::from_str(r#"{"items":[],"next":null,"offset":40,"limit":10}"#).unwrap();
        assert_eq!(next_offset(&last, 40, 10, SEARCH_MAX_OFFSET), None);
        let capped: Paging<ApiItem> = serde_json::from_str(r#"{"items":[],"next":"x","offset":995,"limit":10}"#).unwrap();
        assert_eq!(next_offset(&capped, 995, 10, SEARCH_MAX_OFFSET), None);
    }

    #[test]
    fn playlists() {
        let p = to_playlist(
            serde_json::from_str(r#"{"id":"pl1","name":"","owner":{"display_name":"Sam"},"items":{"total":12}}"#).unwrap(),
        )
        .unwrap();
        assert_eq!(p.name, "Untitled playlist");
        assert_eq!(p.owner, "Sam");
        assert_eq!(p.total, Some(12));
        let old = to_playlist(serde_json::from_str(r#"{"id":"pl2","name":"Mix","tracks":{"total":3}}"#).unwrap()).unwrap();
        assert_eq!(old.total, Some(3));
    }
}
