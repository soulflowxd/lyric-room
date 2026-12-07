import { useCallback, useEffect, useRef, useState } from 'react'
import type { Update } from '@tauri-apps/plugin-updater'
import { isTauri } from './player'

/**
 * In-app updates through Tauri's updater plugin. The plugin reads latest.json from the newest
 * GitHub release (endpoint in tauri.conf.json) and only installs a download whose signature
 * matches the public key there. See PRIVACY.md for what GitHub sees.
 */

export type UpdateState =
  | { kind: 'idle' }
  | { kind: 'available'; version: string }
  /** `progress` is 0..1, or null while the size is unknown. */
  | { kind: 'downloading'; version: string; progress: number | null }
  /** Installed; the app is about to restart. macOS only: on Windows the installer closes the app and reopens it itself. */
  | { kind: 'restarting'; version: string }
  | { kind: 'error'; version: string; message: string }

/** First look a little after launch, so it never competes with getting the lyrics up. */
const FIRST_CHECK_MS = 10_000
const RECHECK_MS = 6 * 60 * 60 * 1000

const IDLE: UpdateState = { kind: 'idle' }

export type Updater = {
  state: UpdateState
  install: () => void
  /** Hide the prompt for this version until the next launch. */
  later: () => void
}

export function useUpdater(enabled: boolean): Updater {
  const [state, setState] = useState<UpdateState>(IDLE)
  const [hidden, setHidden] = useState<string | null>(null)
  const update = useRef<Update | null>(null)
  /** Set while downloading or installing: later checks must not swap the update out. */
  const busy = useRef(false)

  useEffect(() => {
    if (!isTauri || !enabled) return
    let cancelled = false
    const run = async () => {
      if (busy.current) return
      try {
        const { check } = await import('@tauri-apps/plugin-updater')
        const found = await check()
        if (cancelled || busy.current) {
          void found?.close().catch(() => {})
          return
        }
        if (!found) return
        const old = update.current
        update.current = found
        if (old && old !== found) void old.close().catch(() => {})
        setState({ kind: 'available', version: found.version })
      } catch (err) {
        // Offline, GitHub down, or no release yet: try again at the next check, quietly.
        console.warn('update check failed', err)
      }
    }
    const first = setTimeout(run, FIRST_CHECK_MS)
    const every = setInterval(run, RECHECK_MS)
    return () => {
      cancelled = true
      clearTimeout(first)
      clearInterval(every)
    }
  }, [enabled])

  const install = useCallback(() => {
    const u = update.current
    if (!u || busy.current) return
    busy.current = true
    void (async () => {
      let total = 0
      let got = 0
      let shown = -1
      setState({ kind: 'downloading', version: u.version, progress: null })
      try {
        await u.downloadAndInstall((ev) => {
          if (ev.event === 'Started') total = ev.data.contentLength ?? 0
          else if (ev.event === 'Progress' && total > 0) {
            got += ev.data.chunkLength
            // Re-render once per percent, not once per network chunk.
            const pct = Math.min(100, Math.floor((got / total) * 100))
            if (pct !== shown) {
              shown = pct
              setState({ kind: 'downloading', version: u.version, progress: pct / 100 })
            }
          }
        })
        setState({ kind: 'restarting', version: u.version })
        const { relaunch } = await import('@tauri-apps/plugin-process')
        await relaunch()
      } catch (err) {
        busy.current = false
        setState({ kind: 'error', version: u.version, message: typeof err === 'string' ? err : String(err) })
      }
    })()
  }, [])

  const later = useCallback(() => {
    if (state.kind !== 'idle') setHidden(state.version)
  }, [state])

  // Switched off mid-way: forget a prompt that hasn't started installing.
  const installing = state.kind === 'downloading' || state.kind === 'restarting'
  const visible = enabled || installing ? state : IDLE
  const shownState = visible.kind !== 'idle' && !installing && hidden === visible.version ? IDLE : visible
  return { state: shownState, install, later }
}

/** Opens PRIVACY.md (a fixed URL) in the default browser. */
export async function openPrivacyNotice(): Promise<void> {
  if (!isTauri) return
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('open_privacy')
}
