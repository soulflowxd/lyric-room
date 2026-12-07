mod audio;
mod control;
mod media;
mod screens;
mod spotify;

use std::sync::Mutex;
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WindowEvent, Wry,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

/// Window position, size and maximized flag saved before entering overlay or miniplayer mode.
type SavedGeometry = (PhysicalPosition<i32>, PhysicalSize<u32>, bool);

/// How the main window is shown. Overlay and miniplayer each replace the normal window,
/// so at most one is on; switching between them goes back through normal.
#[derive(Clone, Copy, PartialEq, Eq, Default)]
enum View {
    #[default]
    Normal,
    /// Full-screen, transparent, click-through, over other apps.
    Overlay,
    /// A small always-on-top card in the corner.
    Mini,
}

#[derive(Default)]
struct ViewState {
    view: Mutex<View>,
    /// Window geometry (position, size, was-maximized) to restore when going back to normal.
    saved: Mutex<Option<SavedGeometry>>,
    /// Where and how big the miniplayer was when last closed, to open it the same way again.
    mini_geometry: Mutex<Option<(PhysicalPosition<i32>, PhysicalSize<u32>)>>,
    overlay_check: Mutex<Option<CheckMenuItem<Wry>>>,
    mini_check: Mutex<Option<CheckMenuItem<Wry>>>,
}

/// Normal window limits, as in tauri.conf.json.
const MIN_W: f64 = 640.0;
const MIN_H: f64 = 320.0;
/// Miniplayer card size and its gap from the screen edge, in logical pixels.
const MINI_W: f64 = 320.0;
const MINI_H: f64 = 320.0;
const MINI_MARGIN: f64 = 24.0;
/// Smallest miniplayer: room for the title row and the playback row.
const MINI_MIN_W: f64 = 224.0;
const MINI_MIN_H: f64 = 176.0;
/// Largest miniplayer; past this it's no longer "mini".
const MINI_MAX: f64 = 1200.0;

/// Turns a minimized or maximized window into a plain one and returns its geometry to restore later.
fn save_geometry(win: &tauri::WebviewWindow) -> tauri::Result<SavedGeometry> {
    // A minimized window reports (-32000, -32000); restore first so we save a real position.
    if win.is_minimized()? {
        win.unminimize()?;
    }
    let maximized = win.is_maximized()?;
    if maximized {
        win.unmaximize()?;
    }
    Ok((win.outer_position()?, win.outer_size()?, maximized))
}

fn enter_overlay(win: &tauri::WebviewWindow) -> tauri::Result<SavedGeometry> {
    let saved = save_geometry(win)?;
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

fn enter_mini(win: &tauri::WebviewWindow, last: Option<(PhysicalPosition<i32>, PhysicalSize<u32>)>) -> tauri::Result<SavedGeometry> {
    let saved = save_geometry(win)?;
    // Resizable to any shape (a square included) within sensible limits.
    win.set_min_size(Some(LogicalSize::new(MINI_MIN_W, MINI_MIN_H)))?;
    win.set_max_size(Some(LogicalSize::new(MINI_MAX, MINI_MAX)))?;
    win.set_resizable(true)?;
    // The card draws its own rounded edge; the system shadow would outline the square window.
    win.set_shadow(false)?;
    if let Some((pos, size)) = last {
        // Back where the user left it last time (pulled on-screen if that screen is gone).
        win.set_size(size)?;
        win.set_position(pos)?;
        ensure_on_screen(win);
    } else if let Some(mon) = win.current_monitor()? {
        win.set_size(LogicalSize::new(MINI_W, MINI_H))?;
        // Bottom-right of the screen the window is on, clear of the taskbar or Dock.
        let area = mon.work_area();
        let scale = mon.scale_factor();
        let w = (MINI_W * scale).round() as i32;
        let h = (MINI_H * scale).round() as i32;
        let m = (MINI_MARGIN * scale).round() as i32;
        let x = area.position.x + area.size.width as i32 - w - m;
        let y = area.position.y + area.size.height as i32 - h - m;
        win.set_position(PhysicalPosition::new(x, y))?;
    }
    win.set_always_on_top(true)?;
    win.show()?;
    Ok(saved)
}

/// Back to the normal window. Best effort: each step is attempted even if an earlier one fails,
/// so we never strand the user.
fn leave_view(win: &tauri::WebviewWindow, saved: Option<SavedGeometry>) {
    let _ = win.unminimize();
    let _ = win.set_ignore_cursor_events(false);
    let _ = win.set_always_on_top(false);
    let _ = win.set_skip_taskbar(false);
    let _ = win.set_shadow(true);
    let _ = win.set_resizable(true);
    let _ = win.set_max_size(None::<LogicalSize<f64>>);
    let _ = win.set_min_size(Some(LogicalSize::new(MIN_W, MIN_H)));
    if let Some((pos, size, maximized)) = saved {
        let _ = win.set_position(pos);
        let _ = win.set_size(size);
        if maximized {
            let _ = win.maximize();
        }
    }
    ensure_on_screen(win);
    let _ = win.show();
    let _ = win.set_focus();
}

/// Centres the window if its title area isn't on any screen (a monitor was unplugged or the
/// layout changed), so a frameless window can't end up out of reach.
fn ensure_on_screen(win: &tauri::WebviewWindow) {
    let (Ok(pos), Ok(size), Ok(monitors)) = (win.outer_position(), win.outer_size(), win.available_monitors()) else {
        return;
    };
    // The top strip, where the user grabs the window.
    let (x0, x1, y0, y1) = (pos.x, pos.x + size.width as i32, pos.y, pos.y + 48);
    let visible = monitors.iter().any(|m| {
        let (mx, my) = (m.position().x, m.position().y);
        let (mw, mh) = (m.size().width as i32, m.size().height as i32);
        x0.max(mx) + 64 <= x1.min(mx + mw) && y0.max(my) < y1.min(my + mh)
    });
    if !visible && !monitors.is_empty() {
        let _ = win.center();
    }
}

fn apply_view(app: &AppHandle, target: View) -> tauri::Result<()> {
    let Some(win) = app.get_webview_window("main") else { return Ok(()) };
    let st = app.state::<ViewState>();
    let current = *st.view.lock().unwrap();
    if current == target {
        return Ok(());
    }
    if current != View::Normal {
        if current == View::Mini {
            if let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) {
                *st.mini_geometry.lock().unwrap() = Some((pos, size));
            }
        }
        let saved = st.saved.lock().unwrap().take();
        leave_view(&win, saved);
    }
    let mut result = Ok(());
    let mut now = target;
    if target != View::Normal {
        let last_mini = *st.mini_geometry.lock().unwrap();
        let entered = if target == View::Overlay { enter_overlay(&win) } else { enter_mini(&win, last_mini) };
        match entered {
            Ok(saved) => *st.saved.lock().unwrap() = Some(saved),
            Err(e) => {
                // Roll back to a normal, clickable window.
                leave_view(&win, None);
                now = View::Normal;
                result = Err(e);
            }
        }
    }
    *st.view.lock().unwrap() = now;
    if let Some(check) = st.overlay_check.lock().unwrap().as_ref() {
        let _ = check.set_checked(now == View::Overlay);
    }
    if let Some(check) = st.mini_check.lock().unwrap().as_ref() {
        let _ = check.set_checked(now == View::Mini);
    }
    app.emit("overlay-changed", now == View::Overlay)?;
    app.emit("mini-changed", now == View::Mini)?;
    result
}

fn current_view(app: &AppHandle) -> View {
    *app.state::<ViewState>().view.lock().unwrap()
}

#[tauri::command]
fn set_overlay(app: AppHandle, on: bool) -> Result<(), String> {
    apply_view(&app, if on { View::Overlay } else { View::Normal }).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_overlay(app: AppHandle) -> bool {
    current_view(&app) == View::Overlay
}

#[tauri::command]
fn set_mini(app: AppHandle, on: bool) -> Result<(), String> {
    apply_view(&app, if on { View::Mini } else { View::Normal }).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_mini(app: AppHandle) -> bool {
    current_view(&app) == View::Mini
}

/// The privacy notice, opened in the default browser. A fixed URL, so the webview needs no
/// general "open any link" permission.
const PRIVACY_URL: &str = "https://github.com/soulflowxd/lyric-room/blob/main/PRIVACY.md";

#[tauri::command]
fn open_privacy(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener().open_url(PRIVACY_URL, None::<&str>).map_err(|e| e.to_string())
}

/// Turns `view` on, or back to normal if it's already on.
fn toggle_view(app: &AppHandle, view: View) {
    let target = if current_view(app) == view { View::Normal } else { view };
    if let Err(e) = apply_view(app, target) {
        log::warn!("window mode change failed: {e}");
    }
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        ensure_on_screen(&w);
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
/// Miniplayer toggle: Cmd+Shift+M on macOS, Ctrl+Shift+M elsewhere (same modifiers as the overlay).
#[cfg(target_os = "macos")]
const MINI_KEYS: &str = "Cmd+Shift+M";
#[cfg(not(target_os = "macos"))]
const MINI_KEYS: &str = "Ctrl+Shift+M";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let overlay_shortcut = Shortcut::new(Some(OVERLAY_MODS), Code::KeyL);
    let mini_shortcut = Shortcut::new(Some(OVERLAY_MODS), Code::KeyM);

    tauri::Builder::default()
        // Must be the first plugin: a second launch hands over to the running copy and exits.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // Back to the normal window first, otherwise it may come back click-through or tiny.
            let _ = apply_view(app, View::Normal);
            show_main(app);
        }))
        // Used from Rust only (to open the Spotify sign-in page); no opener permissions are granted to the webview.
        .plugin(tauri_plugin_opener::init())
        // Updates: the endpoint and the public key that every download must be signed with are in
        // tauri.conf.json, so the webview can only check for and install genuine releases.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, sc, ev| {
                    if ev.state() != ShortcutState::Pressed {
                        return;
                    }
                    if sc == &overlay_shortcut {
                        toggle_view(app, View::Overlay);
                    } else if sc == &mini_shortcut {
                        toggle_view(app, View::Mini);
                    }
                })
                .build(),
        )
        .manage(media::MediaState::default())
        .manage(ViewState::default())
        .manage(audio::AudioState::default())
        .manage(spotify::SpotifyState::default())
        .manage(control::ControlState::default())
        .invoke_handler(tauri::generate_handler![
            media::get_now_playing,
            set_overlay,
            get_overlay,
            set_mini,
            get_mini,
            open_privacy,
            audio::set_audio_capture,
            spotify::spotify_snapshot,
            spotify::spotify_connect,
            spotify::spotify_cancel_connect,
            spotify::spotify_disconnect,
            spotify::queue::spotify_queue,
            spotify::queue::spotify_queue_add,
            spotify::queue::spotify_search,
            spotify::queue::spotify_playlists,
            spotify::queue::spotify_playlist_items,
            spotify::queue::spotify_thumb,
            control::player_control,
            control::player_volume,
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
            if let Err(e) = app.global_shortcut().register(mini_shortcut) {
                log::warn!("could not register {MINI_KEYS}: {e}");
            }

            let show = MenuItem::with_id(app, "show", "Show Lyric Room", true, None::<&str>)?;
            let overlay_label = format!("Overlay on desktop ({OVERLAY_KEYS})");
            let overlay = CheckMenuItem::with_id(app, "overlay", overlay_label, true, false, None::<&str>)?;
            let mini_label = format!("Miniplayer ({MINI_KEYS})");
            let mini = CheckMenuItem::with_id(app, "mini", mini_label, true, false, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &mini, &overlay, &quit])?;
            *app.state::<ViewState>().overlay_check.lock().unwrap() = Some(overlay);
            *app.state::<ViewState>().mini_check.lock().unwrap() = Some(mini);

            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("Lyric Room")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, ev| match ev.id().as_ref() {
                    "show" => {
                        let _ = apply_view(app, View::Normal);
                        show_main(app);
                    }
                    "overlay" => toggle_view(app, View::Overlay),
                    "mini" => toggle_view(app, View::Mini),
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
                let _ = apply_view(_app, View::Normal);
                show_main(_app);
            }
        });
}
