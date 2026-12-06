# Lyric Room

A Windows desktop app that shows the lyrics of whatever Spotify is playing, synced to the song, in one of 26 visual styles that react to the music.

## Download

Grab `Lyric-Room_x.y.z_x64-setup.exe` from the [latest release](../../releases/latest) and run it. Windows SmartScreen may warn because the installer isn't code-signed: click **More info → Run anyway**.

Then open Spotify, play something, and the lyrics appear. With nothing playing, a demo track runs.

## Styles

Classic, Stack, Pop, Echo, Lens, Text Wall, Book, Drift, Terminal, Stars, Messages, Thread, Notifications, Branches, Web, Vinyl, Karaoke, Roll, Sphere, Spotlight, Space Jets, Split-Flap, Receipt, Cinema, Notebook and Typewriter. Click the style name in the top bar to see them all.

## Two screens

Only one copy of Lyric Room runs at a time; opening it again brings the window back. To show lyrics on a second monitor, click the screen button in the top bar and pick a monitor. The second screen follows the same song but keeps its own style, so each screen can look different. Press Esc on it to close it.

## How it works

- **Now playing:** reads the Windows media session and follows Spotify only. Optionally, Spotify on other devices via the Web API (see below).
- **Lyrics:** looked up on [LRCLIB](https://lrclib.net) by title, artist and length.
- **Audio reaction:** listens to the system output (WASAPI loopback) on your machine only. No audio is recorded or sent anywhere.

## Spotify on your phone

Lyric Room can also follow Spotify when it plays on another device, such as your phone or a speaker. This uses Spotify's official Web API with your own (free) Spotify developer app:

1. Go to [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard), create an app and tick **Web API**.
2. Under **Redirect URIs**, add exactly `http://127.0.0.1:43821/callback` (copy it from the app's **Phone & other devices** panel).
3. Copy the app's **Client ID**, paste it into the **Phone & other devices** panel and click **Connect**. Approve access in the browser window that opens.

If Spotify is playing on this PC, that always wins (it's more precise and the visuals hear the real audio). With Spotify on another device, the visuals follow a gentle built-in beat instead.

**Privacy:** sign-in uses OAuth with PKCE, so there's no client secret. Lyric Room only asks to read what's playing (`user-read-currently-playing`, `user-read-playback-state`). The refresh token is stored in Windows Credential Manager, never in a file or browser storage, and **Disconnect** deletes it. Only `accounts.spotify.com` and `api.spotify.com` are contacted, plus Spotify's image server (`i.scdn.co`) for the album cover.

## Build from source

Needs [Bun](https://bun.sh), [Rust](https://rustup.rs) and the Tauri prerequisites for Windows.

```powershell
bun install
bunx tauri dev      # run in development
bunx tauri build    # make the installer in src-tauri/target/release/bundle/nsis
```

Built with Tauri 2, React 19, Vite, Tailwind, Radix and Motion. Fonts are bundled locally via Fontsource.
