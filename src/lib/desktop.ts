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
  setAudioCapture: async (enabled: boolean) => {
    // No capture on macOS: nothing to switch on, the UI falls back to the built-in beat.
    if (!isTauri || !audioCaptureAvailable) return
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('set_audio_capture', { enabled })
  },
}

/** Tracks overlay mode, which can also be toggled from the tray or Ctrl/Cmd+Shift+L. */
export function useOverlay(enabled = true): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => {
    if (!isTauri || !enabled) return
    let un: (() => void) | undefined
    let disposed = false
    ;(async () => {
      const { invoke } = await import('@tauri-apps/api/core')
      const { listen } = await import('@tauri-apps/api/event')
      const u = await listen<boolean>('overlay-changed', (e) => setOn(e.payload))
      if (disposed) return u()
      un = u
      setOn(await invoke<boolean>('get_overlay'))
    })().catch(console.error)
    return () => {
      disposed = true
      un?.()
    }
  }, [enabled])
  return enabled && on
}
