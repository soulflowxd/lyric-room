mod audio;
mod control;
mod media;
mod screens;
mod spotify;

use std::sync::Mutex;
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WindowEvent, Wry,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

/// Window position, size and maximized flag saved before entering overlay mode.
type SavedGeometry = (PhysicalPosition<i32>, PhysicalSize<u32>, bool);

#[derive(Default)]
struct OverlayState {
    on: Mutex<bool>,
    /// Window geometry (position, size, was-maximized) to restore when leaving overlay mode.
    saved: Mutex<Option<SavedGeometry>>,
    check: Mutex<Option<CheckMenuItem<Wry>>>,
}

fn enter_overlay(win: &tauri::WebviewWindow) -> tauri::Result<SavedGeometry> {
    // A minimized window reports (-32000, -32000); restore first so we save a real position.
    if win.is_minimized()? {
        win.unminimize()?;
    }
    let maximized = win.is_maximized()?;
    if maximized {
        win.unmaximize()?;
    }
    let saved = (win.outer_position()?, win.outer_size()?, maximized);
    if let Some(mon) = win.current_monitor()? {
        win.set_position(*mon.position())?;
        win.set_size(*mon.size())?;
    }
    win.set_always_on_top(true)?;
    // macOS has no taskbar entry to hide; don't let an unsupported call abort overlay mode there.
    #[cfg(not(target_os = "macos"))]
    win.set_skip_taskbar(true)?;
    win.set_shadow(false)?;
    win.show()?;
    // Click-through goes last: if anything above failed, the window stays clickable.
    win.set_ignore_cursor_events(true)?;
    Ok(saved)
}

/// Best effort: each step is attempted even if an earlier one fails, so we never strand the user.
fn leave_overlay(win: &tauri::WebviewWindow, saved: Option<SavedGeometry>) {
    let _ = win.set_ignore_cursor_events(false);
    let _ = win.set_always_on_top(false);
    let _ = win.set_skip_taskbar(false);
    let _ = win.set_shadow(true);
    if let Some((pos, size, maximized)) = saved {
        let _ = win.set_position(pos);
        let _ = win.set_size(size);
        if maximized {
            let _ = win.maximize();
        }
    }
    let _ = win.show();
    let _ = win.set_focus();
}

fn apply_overlay(app: &AppHandle, on: bool) -> tauri::Result<()> {
    let Some(win) = app.get_webview_window("main") else { return Ok(()) };
    let st = app.state::<OverlayState>();
    if *st.on.lock().unwrap() == on {
        return Ok(());
    }
    if on {
        match enter_overlay(&win) {
            Ok(saved) => *st.saved.lock().unwrap() = Some(saved),
            Err(e) => {
                // Roll back to a normal, clickable window.
                leave_overlay(&win, None);
                return Err(e);
            }
        }
    } else {
        let saved = st.saved.lock().unwrap().take();
        leave_overlay(&win, saved);
    }
    *st.on.lock().unwrap() = on;
    if let Some(check) = st.check.lock().unwrap().as_ref() {
        let _ = check.set_checked(on);
    }
    app.emit("overlay-changed", on)?;
    Ok(())
}

#[tauri::command]
fn set_overlay(app: AppHandle, on: bool) -> Result<(), String> {
    apply_overlay(&app, on).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_overlay(state: tauri::State<'_, OverlayState>) -> bool {
    *state.on.lock().unwrap()
}

fn toggle_overlay(app: &AppHandle) {
    let on = *app.state::<OverlayState>().on.lock().unwrap();
    if let Err(e) = apply_overlay(app, !on) {
        log::warn!("overlay toggle failed: {e}");
    }
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Overlay toggle: Cmd+Shift+L on macOS, Ctrl+Shift+L elsewhere.
#[cfg(target_os = "macos")]
const OVERLAY_MODS: Modifiers = Modifiers::SUPER.union(Modifiers::SHIFT);
#[cfg(not(target_os = "macos"))]
const OVERLAY_MODS: Modifiers = Modifiers::CONTROL.union(Modifiers::SHIFT);
#[cfg(target_os = "macos")]
const OVERLAY_KEYS: &str = "Cmd+Shift+L";
#[cfg(not(target_os = "macos"))]
const OVERLAY_KEYS: &str = "Ctrl+Shift+L";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let overlay_shortcut = Shortcut::new(Some(OVERLAY_MODS), Code::KeyL);

    tauri::Builder::default()
        // Must be the first plugin: a second launch hands over to the running copy and exits.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // Leave overlay mode first, otherwise the window comes back click-through and unusable.
            let _ = apply_overlay(app, false);
            show_main(app);
        }))
        // Used from Rust only (to open the Spotify sign-in page); no opener permissions are granted to the webview.
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, sc, ev| {
                    if sc == &overlay_shortcut && ev.state() == ShortcutState::Pressed {
                        toggle_overlay(app);
                    }
                })
                .build(),
        )
        .manage(media::MediaState::default())
        .manage(OverlayState::default())
        .manage(audio::AudioState::default())
        .manage(spotify::SpotifyState::default())
        .manage(control::ControlState::default())
        .invoke_handler(tauri::generate_handler![
            media::get_now_playing,
            set_overlay,
            get_overlay,
            audio::set_audio_capture,
            spotify::spotify_snapshot,
            spotify::spotify_connect,
            spotify::spotify_cancel_connect,
            spotify::spotify_disconnect,
            control::player_control,
            screens::screens_info,
            screens::open_second_screen,
            screens::close_second_screen
        ])
        .on_window_event(|window, event| {
            if let WindowEvent::Destroyed = event {
                let app = window.app_handle();
                // A closed window no longer holds system-audio capture open.
                app.state::<audio::AudioState>().set_wanted(window.label(), false);
                match window.label() {
                    // Closing the main window takes the second screen with it, so the app can exit.
                    "main" => screens::close(app),
                    screens::LABEL => {
                        let _ = app.emit("second-screen-changed", false);
                    }
                    _ => {}
                }
            }
        })
        .setup(move |app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default().level(log::LevelFilter::Info).build(),
                )?;
            }

            if let Err(e) = app.global_shortcut().register(overlay_shortcut) {
                log::warn!("could not register {OVERLAY_KEYS}: {e}");
            }

            let show = MenuItem::with_id(app, "show", "Show Lyric Room", true, None::<&str>)?;
            let overlay_label = format!("Overlay on desktop ({OVERLAY_KEYS})");
            let overlay = CheckMenuItem::with_id(app, "overlay", overlay_label, true, false, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &overlay, &quit])?;
            *app.state::<OverlayState>().check.lock().unwrap() = Some(overlay);

            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("Lyric Room")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, ev| match ev.id().as_ref() {
                    "show" => {
                        let _ = apply_overlay(app, false);
                        show_main(app);
                    }
                    "overlay" => toggle_overlay(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, ev| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;

            media::spawn(app.handle().clone());
            let enabled = app.state::<audio::AudioState>().enabled.clone();
            audio::spawn(app.handle().clone(), enabled);
            spotify::spawn(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Lyric Room")
        .run(|_app, _event| {
            // Clicking the Dock icon brings back a window that was closed to the menu bar.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                let _ = apply_overlay(_app, false);
                show_main(_app);
            }
        });
}
