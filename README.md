# Lyric Room

A desktop app for Windows and macOS that shows the lyrics of whatever Spotify is playing, synced to the song, in one of 26 visual styles that react to the music.

## Install on Windows

Windows 10 or 11, 64-bit.

1. Download `Lyric-Room_x.y.z_x64-setup.exe` from the [latest release](../../releases/latest) (under **Assets**).
2. Run it. The installer isn't code-signed, so Windows SmartScreen may say "Windows protected your PC": click **More info**, then **Run anyway**.
3. Follow the installer. It installs for your user only (no admin rights needed) and adds Lyric Room to the Start menu.
4. Open Spotify on this PC and play something. The lyrics appear right away. With nothing playing, a demo track runs.

Lyric Room tells you when a new version is out: click **Update** on the card that appears and it installs and restarts, keeping your settings. (Versions before 0.6.0 can't do this yet: download the newer installer once and run it.) To uninstall, go to **Settings → Apps → Installed apps → Lyric Room → Uninstall**.

Handy on Windows:

- **Ctrl+Shift+M** turns the miniplayer (a small always-on-top card) on and off, and **Ctrl+Shift+L** the full-screen overlay.
- While it runs, Lyric Room has a tray icon: click it to bring the window back (handy in overlay or miniplayer mode), or right-click it for the miniplayer, overlay and Quit. Closing the window quits the app.

## Install on Mac

1. Download `Lyric-Room_x.y.z_universal.dmg` from the [latest release](../../releases/latest). It runs on Apple Silicon and Intel Macs (macOS 11 or later).
2. Open the .dmg and drag **Lyric Room** to **Applications**.
3. The app isn't signed with an Apple developer certificate, so the first time, right-click (or Control-click) it in Applications and choose **Open**, then **Open** again. If macOS only offers to move it to the Trash, go to **System Settings → Privacy & Security**, scroll down and click **Open Anyway** next to Lyric Room.
4. Play something in the Spotify app. macOS asks whether Lyric Room may control Spotify: click **Allow** (Lyric Room only reads the song and position). If you clicked Don't Allow, turn it on under **System Settings → Privacy & Security → Automation → Lyric Room → Spotify**.

Differences on Mac:

- The visuals move to a built-in beat instead of listening to the audio (macOS doesn't let apps hear system audio without extra permissions).
- The shortcuts use Cmd instead of Ctrl: **Cmd+Shift+M** for the miniplayer and **Cmd+Shift+L** for the overlay. Lyric Room lives in the menu bar when its window is closed; click the Dock icon or the menu bar icon to bring it back.
- Phone mode (Spotify sign-in, below) works the same; the sign-in is stored in the macOS Keychain.

## Styles

Classic, Stack, Pop, Echo, Lens, Text Wall, Book, Drift, Terminal, Stars, Messages, Thread, Notifications, Branches, Web, Vinyl, Karaoke, Roll, Sphere, Spotlight, Space Jets, Split-Flap, Receipt, Cinema, Notebook and Typewriter. Click the style name in the top bar to see them all.

## Two screens

Only one copy of Lyric Room runs at a time; opening it again brings the window back. To show lyrics on a second monitor, click the screen button in the top bar and pick a monitor. The second screen follows the same song but keeps its own style, so each screen can look different. Press Esc on it to close it.

## How it works

- **Now playing:** reads the Windows media session (on Mac, asks the Spotify app through AppleScript, only while Spotify is already running) and follows Spotify only. Optionally, Spotify on other devices via the Web API (see below).
- **Lyrics:** looked up on [LRCLIB](https://lrclib.net) by title, artist, album and length.
- **Updates:** checks GitHub for a new version shortly after launch and every 6 hours; turn this off under **Font & size → Check for updates**. Updates are signed, and the app refuses one whose signature doesn't match.
- **Audio reaction (Windows):** listens to the system output (WASAPI loopback) on your machine only. No audio is recorded or sent anywhere. On Mac, a built-in beat is used instead.

## Spotify on your phone

Lyric Room can also follow Spotify when it plays on another device, such as your phone or a speaker. This uses Spotify's official Web API with your own (free) Spotify developer app:

1. Go to [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard), create an app and tick **Web API**.
2. Under **Redirect URIs**, add exactly `http://127.0.0.1:43821/callback` (copy it from the app's **Phone & other devices** panel).
3. Copy the app's **Client ID**, paste it into the **Phone & other devices** panel and click **Connect**. Approve access in the browser window that opens.

If Spotify is playing on this PC, that always wins (it's more precise and the visuals hear the real audio). With Spotify on another device, the visuals follow a gentle built-in beat instead.

**Privacy:** sign-in uses OAuth with PKCE, so there's no client secret. Lyric Room asks to read what's playing (`user-read-currently-playing`, `user-read-playback-state`) to control playback and volume from its buttons (`user-modify-playback-state`), and to list your playlists for the queue panel (`playlist-read-private`, `playlist-read-collaborative`). Searches typed in the queue panel go to Spotify. The refresh token is stored in Windows Credential Manager (on Mac, the Keychain), never in a file or browser storage, and **Disconnect** deletes it. Only `accounts.spotify.com` and `api.spotify.com` are contacted, plus Spotify's image servers (`*.scdn.co`, `*.spotifycdn.com`) for the album cover.

## Privacy

No accounts, no analytics, no ads. See [PRIVACY.md](PRIVACY.md) for everything the app stores and every service it contacts.

## Build from source

Needs [Bun](https://bun.sh), [Rust](https://rustup.rs) and the Tauri prerequisites for Windows or macOS (Xcode Command Line Tools).

```powershell
bun install
bunx tauri dev      # run in development
bunx tauri build    # make the installer in src-tauri/target/release/bundle/nsis (Windows) or bundle/dmg (macOS)
```

Pushing a `v*` tag runs `.github/workflows/release.yml`, which builds the Windows installer and a universal macOS .dmg, signs the update bundles, and attaches them plus `latest.json` (what installed apps check) to that tag's GitHub release. It needs the `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` repository secrets. Local builds need the same two as environment variables.

Built with Tauri 2, React 19, Vite, Tailwind, Radix and Motion. Fonts are bundled with the app, never loaded from a web font service. The app font, Allo Sharp, is Allo with its corners sharpened, under the SIL Open Font License (see `src/assets/fonts/allo-sharp/OFL.txt`).
