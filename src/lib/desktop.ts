import { useEffect, useState } from 'react'
import { isTauri } from './player'

/** Thin wrappers so the UI also runs in a plain browser during development. */
async function win() {
  const { getCurrentWindow } = await import('@tauri-apps/api/window')
  return getCurrentWindow()
}

/** Running on macOS (WKWebView reports "Macintosh" in its user agent). */
export const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent)

/** Keys that toggle overlay mode: Cmd+Shift+L on macOS, Ctrl+Shift+L elsewhere (see src-tauri/src/lib.rs). */
export const overlayShortcut = isMac ? 'Cmd+Shift+L' : 'Ctrl+Shift+L'
/** Keys that toggle the miniplayer: Cmd+Shift+M on macOS, Ctrl+Shift+M elsewhere. */
export const miniShortcut = isMac ? 'Cmd+Shift+M' : 'Ctrl+Shift+M'

/**
 * Whether system-audio capture exists on this platform. Only Windows (WASAPI loopback) has it; on
 * macOS the visuals always use the built-in beat. Use with `audioCaptureNote` to label any audio toggle.
 */
export const audioCaptureAvailable = !isMac
export const audioCaptureNote = audioCaptureAvailable ? null : 'Not available on Mac'

/** Where the Spotify sign-in is stored, for UI copy. */
export const credentialStoreName = isMac ? 'the macOS Keychain' : 'Windows Credential Manager'

export const desktop = {
  minimize: async () => isTauri && (await win()).minimize(),
  toggleMaximize: async () => isTauri && (await win()).toggleMaximize(),
  /** Close hides to the tray; Quit is in the tray menu. */
  hide: async () => isTauri && (await win()).hide(),
  setOverlay: async (on: boolean) => {
    if (!isTauri) return
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('set_overlay', { on })
  },
  setMini: async (on: boolean) => {
    if (!isTauri) return
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('set_mini', { on })
  },
  setAudioCapture: async (enabled: boolean) => {
    // No capture on macOS: nothing to switch on, the UI falls back to the built-in beat.
    if (!isTauri || !audioCaptureAvailable) return
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('set_audio_capture', { enabled })
  },
}

/** Follows a window mode the backend owns: its getter command plus its change event. */
function useWindowMode(getter: string, event: string, enabled: boolean): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => {
    if (!isTauri || !enabled) return
    let un: (() => void) | undefined
    let disposed = false
    ;(async () => {
      const { invoke } = await import('@tauri-apps/api/core')
      const { listen } = await import('@tauri-apps/api/event')
      const u = await listen<boolean>(event, (e) => setOn(e.payload))
      if (disposed) return u()
      un = u
      setOn(await invoke<boolean>(getter))
    })().catch(console.error)
    return () => {
      disposed = true
      un?.()
    }
  }, [enabled, getter, event])
  return enabled && on
}

/** Tracks overlay mode, which can also be toggled from the tray or Ctrl/Cmd+Shift+L. */
export const useOverlay = (enabled = true) => useWindowMode('get_overlay', 'overlay-changed', enabled)

/** Tracks the miniplayer, which can also be toggled from the tray or Ctrl/Cmd+Shift+M. */
export const useMini = (enabled = true) => useWindowMode('get_mini', 'mini-changed', enabled)

/**
 * Corner radius of the main window as the OS draws it: Windows 11 rounds normal windows (8px)
 * but not maximized or full-screen ones. Decorations like the edge glow follow it.
 */
export function useFrameRadius(enabled: boolean): string {
  const [radius, setRadius] = useState('0px')
  useEffect(() => {
    if (!enabled || !isTauri || !/Windows/.test(navigator.userAgent)) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
      const win = getCurrentWindow()
      const check = async () => {
        const square = (await win.isMaximized().catch(() => false)) || (await win.isFullscreen().catch(() => false))
        if (!disposed) setRadius(square ? '0px' : '8px')
      }
      await check()
      const un = await win.onResized(() => void check())
      if (disposed) un()
      else unlisten = un
    })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [enabled])
  return enabled ? radius : '0px'
}
