import { useCallback, useEffect, useRef, useState } from 'react'
import { demoControls, isTauri, type LocalControls, type PlayerState, type Source } from './player'
import { getRemoteSyncMs } from './settings'
import type { SpotifyStatus } from './spotify'

/**
 * Playback controls for whatever the window is showing: this computer's Spotify app, Spotify
 * on another device (Web API, needs Premium), or the demo song (a local clock).
 * Rust side: src-tauri/src/control.rs (`player_control`).
 */

type Action = 'toggle' | 'next' | 'previous' | 'seek'

export const RECONNECT_TEXT = 'Reconnect to allow playback control'
const PREMIUM_TEXT = 'Controlling playback on other devices needs Spotify Premium'

export type Transport = {
  source: Source
  playing: boolean
  durationMs: number
  /** Why all controls are off (e.g. an old Spotify sign-in), or null. */
  disabledReason: string | null
  /** The Spotify sign-in predates playback control: connect again to grant it. */
  needsReconnect: boolean
  canToggle: boolean
  canPrevious: boolean
  canNext: boolean
  canSeek: boolean
  /** Tooltip text for a disabled button. */
  nextReason: string | null
  previousReason: string | null
  seekReason: string | null
  toggle: () => void
  next: () => void
  previous: () => void
  /** Seek to a position as shown in the UI (what `getPosition` returns). */
  seekTo: (ms: number) => void
  seekBy: (deltaMs: number) => void
  /** Last command error, cleared after a few seconds. */
  error: string | null
}

async function invoke(source: 'local' | 'remote', action: Action, positionMs?: number) {
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('player_control', { source, action, positionMs })
}

export function useTransport({
  state,
  getPosition,
  localControls,
  spotifyStatus,
}: {
  state: PlayerState
  getPosition: () => number
  localControls: LocalControls | null
  spotifyStatus: SpotifyStatus
}): Transport {
  const { source } = state
  const durationMs = state.track.durationMs
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!error) return
    const t = setTimeout(() => setError(null), 4000)
    return () => clearTimeout(t)
  }, [error])

  let disabledReason: string | null = null
  let needsReconnect = false
  let caps: LocalControls
  if (source === 'demo') {
    caps = { playPause: true, previous: true, next: false, seek: true }
  } else if (source === 'local') {
    caps = localControls ?? { playPause: false, previous: false, next: false, seek: false }
    if (!isTauri) disabledReason = 'Available in the desktop app'
  } else {
    caps = { playPause: true, previous: true, next: true, seek: true }
    if (!spotifyStatus.canControl) {
      disabledReason = RECONNECT_TEXT
      needsReconnect = true
    }
  }
  // Not a disabled state: an upgraded account (or a one-off refusal) must be able to try again.
  const notice = source === 'remote' && spotifyStatus.needsPremium ? PREMIUM_TEXT : null
  const off = disabledReason !== null
  const canSeek = !off && caps.seek && durationMs > 0

  // Commands read the latest values through a ref, so the callbacks below stay stable.
  const latest = useRef({ source, durationMs, canSeek, getPosition })
  latest.current = { source, durationMs, canSeek, getPosition }

  const run = useCallback((action: Action, positionMs?: number) => {
    const { source, durationMs } = latest.current
    if (source === 'demo') {
      if (action === 'toggle') demoControls.toggle(durationMs)
      else if (action === 'previous') demoControls.seek(0, durationMs)
      else if (action === 'seek' && positionMs !== undefined) demoControls.seek(positionMs, durationMs)
      return
    }
    if (!isTauri) return
    invoke(source, action, positionMs).then(
      () => setError(null),
      (err: unknown) => setError(typeof err === 'string' ? err : "Couldn't control playback."),
    )
  }, [])

  const seekTo = useCallback(
    (ms: number) => {
      const { source, durationMs, canSeek } = latest.current
      if (!canSeek || !Number.isFinite(ms)) return
      // Remote positions are shown minus the phone-sync offset; Spotify wants the raw one.
      const raw = source === 'remote' ? ms + getRemoteSyncMs() : ms
      // Stop short of the very end: seeking onto it skips to the next track.
      run('seek', Math.round(Math.max(0, Math.min(durationMs - 1000, raw))))
    },
    [run],
  )

  return {
    source,
    playing: state.playing,
    durationMs,
    disabledReason,
    needsReconnect,
    canToggle: !off && caps.playPause,
    canPrevious: !off && caps.previous,
    canNext: !off && caps.next,
    canSeek,
    nextReason: disabledReason ?? (source === 'demo' ? 'The demo has no next track' : caps.next ? null : 'Spotify has no next track'),
    previousReason: disabledReason ?? (caps.previous ? null : "Spotify doesn't allow going back right now"),
    seekReason:
      disabledReason ??
      (canSeek ? null : caps.seek ? 'Song length unknown' : "Spotify doesn't allow seeking from other apps"),
    toggle: useCallback(() => run('toggle'), [run]),
    next: useCallback(() => run('next'), [run]),
    previous: useCallback(() => run('previous'), [run]),
    seekTo,
    seekBy: useCallback((d: number) => seekTo(latest.current.getPosition() + d), [seekTo]),
    error: error ?? notice,
  }
}
