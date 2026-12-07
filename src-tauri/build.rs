fn main() {
  // Listing the app's commands makes Tauri generate `allow-<command>` permissions for them,
  // so the webview can only call what capabilities/default.json grants.
  tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
    "get_now_playing",
    "set_overlay",
    "get_overlay",
    "set_mini",
    "get_mini",
    "set_audio_capture",
    "spotify_snapshot",
    "spotify_connect",
    "spotify_cancel_connect",
    "spotify_disconnect",
    "player_control",
    "player_volume",
    "screens_info",
    "open_second_screen",
    "close_second_screen",
  ])))
  .expect("failed to run tauri-build");
}
