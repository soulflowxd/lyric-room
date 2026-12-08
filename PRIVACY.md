# Privacy notice for Lyric Room

Last updated: 7 December 2026

Lyric Room is a desktop app for Windows and macOS. It shows synced lyrics for whatever Spotify is playing.

The short version:

- There are no Lyric Room accounts.
- There are no analytics, no ads and no tracking.
- Lyric Room has no server of its own. The developer receives no data from the app.
- The app talks only to the services listed below, and only to do its job.

## What's stored on your device

Everything below stays on your computer. None of it is sent to the developer.

| What | Where | Details |
| --- | --- | --- |
| Settings | The app's web storage (localStorage) | Style, font, size, colours, album cover background, visualizer, edge glow, album art intro, speed sliders, phone sync offset, which lyrics version you picked for a song, whether to check for updates, and your Spotify Client ID if you entered one. |
| Per-song timing fixes | The app's web storage (localStorage) | If you nudge a song's lyric timing, the app saves the offset together with that song's title and artist, so it can reuse it next time. |
| Second screen settings | The app's web storage (localStorage) | The second window's own look, if you use it. |
| Walkthrough and demo state | The app's web storage (localStorage) | The date you finished the first-run walkthrough, and where the demo song is up to. |
| Font files you load | The app's web storage (IndexedDB) | Font files you add stay on your computer. They are never uploaded. |
| Spotify sign-in | Windows Credential Manager, or the macOS Keychain | Only if you connect Spotify. It holds your Spotify Client ID, a refresh token and the list of permissions Spotify granted. The short-lived access token is kept in memory only and is gone when the app closes. Tokens are never written to a file, to web storage, or to a log. |

Lyrics, album covers and Spotify replies are kept in memory while the app runs. They are not saved to disk by the app.

Installed versions of Lyric Room do not write log files.

If you choose to see fonts installed on your computer, the app asks the system for the list. That list stays on your computer.

## What leaves your device

| Service | What is sent | When | How to turn it off |
| --- | --- | --- | --- |
| **LRCLIB** (`lrclib.net`), a free, open lyrics database | The song's title, artist, album and length. The app also searches by title and each credited artist (up to 3), so it can pick the best-timed upload and offer the others under **Try another version**. Like any web request, LRCLIB also sees your IP address and a standard browser user agent. | Once per new song that Spotify plays. Results are reused for the rest of the session. | There is no switch. Lyrics can't be shown without this lookup. If you don't want songs looked up, close the app while you listen. |
| **Spotify accounts and Web API** (`accounts.spotify.com`, `api.spotify.com`) | Only if you connect Spotify. Sign-in uses your own Spotify developer Client ID and OAuth with PKCE (there is no client secret). After that, the app sends your access token with each request. Requests read what's playing and your device name, and send play, pause, skip, seek and volume commands when you press those buttons. If you use the queue panel, the app also reads your queue and playlists, sends your search text to Spotify, and adds songs to your queue. Spotify also sees your IP address and a `LyricRoom/<version>` user agent. | About once a second while a song plays on your connected account, less often when nothing is playing. Commands, searches and playlist reads only happen when you use them. | Don't connect Spotify, or click **Disconnect**. Lyric Room then makes no requests to these two hosts. |
| **Spotify image CDN** (`i.scdn.co` and other `*.scdn.co` or `*.spotifycdn.com` hosts) | A request for the album cover image. The CDN sees your IP address and which cover was requested. No token or account details are sent. | Once per new song. Also for small covers in the queue panel. | **Windows:** this only happens if you connected Spotify. Without it, the cover comes from Windows itself. **macOS:** the cover is downloaded from Spotify's CDN whenever the Spotify app is playing, even if you never connected Spotify. There is no switch for this. |
| **GitHub** (`github.com` and GitHub's download servers) | A request for a small file that says what the latest version is. If you click **Update**, a download of the update. GitHub sees your IP address and basic request details such as the user agent. No account or listening data is sent. Every download is checked against a signature before it is installed. If the check fails, nothing is installed. | About 10 seconds after the app starts, and again every 6 hours while it is open. The installer is only downloaded when you click **Update**. | Turn off **Check for updates** in the **Font & size** panel of the top bar. When it's off, the app makes no update requests at all. |

When you connect Spotify, the app opens Spotify's sign-in page in your web browser. Spotify then sends you back to a one-time listener on your own computer (`127.0.0.1`). That listener only accepts connections from your own computer and closes when sign-in ends.

Links that open in your browser (Spotify sign-in, this privacy notice on GitHub) are handled by your browser, under that browser's and that site's own privacy terms.

Each service above has its own privacy policy. Lyric Room has no control over what they do with the requests they receive.

## How the app reads what's playing

- **Windows:** the app reads the Spotify app's media info from Windows (the same info shown in the volume flyout). It ignores other apps such as browsers or video players.
- **macOS:** the app asks the Spotify app for the current song through AppleScript. macOS asks you to allow this the first time. You can change it in System Settings, Privacy & Security, Automation.

This happens on your computer. Nothing is sent anywhere to do it.

## Audio

On Windows, the visualizers and the edge glow react to the music. To do this, the app listens to your computer's sound output and works out how loud each range of frequencies is. This analysis happens on your computer, in memory.

The audio is never recorded, never saved and never sent anywhere.

The app only listens while a visualizer or the edge glow is on. Turn both off to stop it. The edge glow is on by default.

On macOS, the app does not listen to system audio. The visuals follow a built-in beat instead.

## How to delete your data

**Disconnect Spotify.** Click **Disconnect** in the app. This deletes the sign-in from Windows Credential Manager or the macOS Keychain. To also stop the app from using your Spotify developer app, you can remove its access on your Spotify account page, or delete the developer app in Spotify's developer dashboard.

**Uninstall the app.**

- Windows: Settings, Apps, Installed apps, Lyric Room, Uninstall.
- macOS: drag Lyric Room from Applications to the Trash.

Uninstalling might not remove your settings. To remove them, delete these folders after uninstalling:

- **Windows:** `%LOCALAPPDATA%\app.lyricroom.desktop`. Your settings, timing fixes and loaded fonts are in the `EBWebView` folder inside it.
- **macOS:** we believe the settings are in `~/Library/WebKit/app.lyricroom.desktop`, with temporary files in `~/Library/Caches/app.lyricroom.desktop`. If you find a folder named `app.lyricroom.desktop` in `~/Library/Application Support`, you can delete that too.

If you connected Spotify and uninstalled without disconnecting first, the sign-in may still be saved:

- **Windows:** open Credential Manager, choose Windows Credentials, and remove the entry whose name contains `app.lyricroom.desktop.spotify`.
- **macOS:** open Keychain Access and delete the item named `app.lyricroom.desktop.spotify`.

Data held by LRCLIB, Spotify or GitHub is covered by their own policies. Lyric Room can't delete it for you.

## Children

Lyric Room has no accounts and doesn't collect personal data, so it doesn't knowingly collect data from children. Spotify has its own age requirements for its accounts.

## Changes to this notice

If the app starts sending or storing anything new, this notice will be updated first. The date at the top shows when it last changed. The full history of this file is on GitHub.

## Contact

Questions or concerns: open an issue at <https://github.com/soulflowxd/lyric-room/issues>. Issues are public, so please don't post tokens, Client IDs or other private details there.
