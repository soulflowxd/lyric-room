//! "Show on another screen": one extra lyrics window (label `screen-2`), borderless
//! fullscreen on a chosen monitor, or a normal window when only one monitor exists.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

pub const LABEL: &str = "screen-2";

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    /// OS name, e.g. `\\.\DISPLAY2`. Used to pick the monitor again.
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub x: i32,
    pub y: i32,
    pub scale: f64,
    pub primary: bool,
    /// The main window is on this monitor.
    pub has_main: bool,
    /// The second screen is showing on this monitor.
    pub has_second: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScreensInfo {
    pub monitors: Vec<MonitorInfo>,
    pub open: bool,
    pub fullscreen: bool,
}

fn monitor_name(m: &tauri::Monitor) -> String {
    m.name().cloned().unwrap_or_default()
}

fn current_monitor_name(app: &AppHandle, label: &str) -> Option<String> {
    let w = app.get_webview_window(label)?;
    w.current_monitor().ok().flatten().map(|m| monitor_name(&m))
}

#[tauri::command]
pub fn screens_info(app: AppHandle) -> Result<ScreensInfo, String> {
    let monitors = app.available_monitors().map_err(|e| e.to_string())?;
    let primary = app.primary_monitor().ok().flatten().map(|m| monitor_name(&m));
    let main_on = current_monitor_name(&app, "main");
    let second = app.get_webview_window(LABEL);
    let second_on = current_monitor_name(&app, LABEL);
    let fullscreen = second.as_ref().and_then(|w| w.is_fullscreen().ok()).unwrap_or(false);
    let monitors = monitors
        .iter()
        .map(|m| {
            let name = monitor_name(m);
            MonitorInfo {
                width: m.size().width,
                height: m.size().height,
                x: m.position().x,
                y: m.position().y,
                scale: m.scale_factor(),
                primary: primary.as_deref() == Some(name.as_str()),
                has_main: main_on.as_deref() == Some(name.as_str()),
                has_second: second.is_some() && second_on.as_deref() == Some(name.as_str()),
                name,
            }
        })
        .collect();
    Ok(ScreensInfo { monitors, open: second.is_some(), fullscreen })
}

/// Opens the second screen, or moves it if it is already open.
/// `monitor`: OS monitor name to fill (borderless fullscreen), or None for a normal window.
/// Async because building a window from a synchronous command can deadlock on Windows.
#[tauri::command]
pub async fn open_second_screen(app: AppHandle, monitor: Option<String>) -> Result<(), String> {
    let target = match &monitor {
        Some(name) => {
            let all = app.available_monitors().map_err(|e| e.to_string())?;
            let found = all.into_iter().find(|m| m.name() == Some(name));
            Some(found.ok_or("That screen is no longer connected.")?)
        }
        None => None,
    };

    let win = match app.get_webview_window(LABEL) {
        Some(w) => w,
        None => WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("index.html?screen=2".into()))
            .title("Lyric Room · second screen")
            .decorations(false)
            .resizable(true)
            .min_inner_size(320.0, 200.0)
            .inner_size(960.0, 540.0)
            .center()
            .background_color(tauri::window::Color(0, 0, 0, 255))
            .visible(false)
            .build()
            // Two quick requests can race to create it; use the one that won.
            .or_else(|e| app.get_webview_window(LABEL).ok_or(e))
            .map_err(|e| e.to_string())?,
    };

    let place = || -> tauri::Result<()> {
        if win.is_fullscreen()? {
            win.set_fullscreen(false)?;
        }
        if let Some(m) = &target {
            // Move onto the monitor's work area first: fullscreen fills the window's current monitor.
            let area = m.work_area();
            win.set_position(PhysicalPosition::new(area.position.x, area.position.y))?;
            win.set_size(PhysicalSize::new(area.size.width, area.size.height))?;
            win.set_fullscreen(true)?;
        }
        win.show()?;
        win.unminimize()?;
        win.set_focus()?;
        Ok(())
    };
    if let Err(e) = place() {
        // Never leave an invisible window behind.
        let _ = win.show();
        return Err(e.to_string());
    }
    let _ = app.emit("second-screen-changed", true);
    Ok(())
}

#[tauri::command]
pub fn close_second_screen(app: AppHandle) -> Result<(), String> {
    close(&app);
    Ok(())
}

pub fn close(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        // destroy() skips close-requested handlers, so this always succeeds.
        let _ = w.destroy();
    }
}
