import { useCallback, useEffect, useRef, useState } from 'react'
import { demoControls, isTauri, type LocalControls, type PlayerState, type Source } from './player'
import { getRemoteSyncMs } from './settings'
import type { SpotifyStatus } from './spotify'

/**
 * Playback controls for whatever the window is showing: this computer's Spotify app, Spotify
 * on another device (Web API, needs Premium), or the demo song (a local clock).
 * Rust side: src-tauri/src/control.rs (`player_control`, `player_volume`).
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
  /** Spotify's own volume (not the system's), 0–100, as the source last reported it; null = not known yet. */
  volume: number | null
  /** Why the volume can't be changed right now, or null. */
  volumeReason: string | null
  /**
   * Sets Spotify's volume right away; the caller throttles while dragging. Resolves to the
   * level the source reports, or null if it failed (the error is shown like other commands).
   */
  setVolume: (percent: number) => Promise<number | null>
  /** Asks the source for its current volume (e.g. when the volume control opens). */
  refreshVolume: () => void
  /** Last command error, cleared after a few seconds. */
  error: string | null
}

const DEMO_VOLUME_TEXT = 'The demo song has no sound to adjust'

async function invokeVolume(source: 'local' | 'remote', percent?: number): Promise<number> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<number>('player_volume', { source, percent })
}

async function invoke(source: 'local' | 'remote', action: Action, positionMs?: number) {
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('player_control', { source, action, positionMs })
}

/** The backend's "too many volume changes" refusal: temporary, not a lack of permission. */
function isRateLimited(err: unknown): boolean {
  return typeof err === 'string' && err.startsWith('Too many volume changes')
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

  // Volume belongs to one source (and, for Spotify elsewhere, one device): a reading for
  // another key counts as unknown.
  const volumeKey = `${source}:${source === 'remote' ? (spotifyStatus.device ?? '') : ''}`
  const fixedVolumeReason =
    source === 'demo' ? DEMO_VOLUME_TEXT : !isTauri ? 'Available in the desktop app' : disabledReason

  // Commands read the latest values through a ref, so the callbacks below stay stable.
  const latest = useRef({ source, durationMs, canSeek, getPosition, volumeKey, fixedVolumeReason })
  latest.current = { source, durationMs, canSeek, getPosition, volumeKey, fixedVolumeReason }
  const [vol, setVol] = useState<{ key: string; percent: number | null; reason: string | null }>({
    key: '',
    percent: null,
    reason: null,
  })
  /** Bumped per volume change, so replies to older requests don't overwrite newer ones. */
  const volSeq = useRef(0)
  /** Volume changes waiting for a reply: a reading taken meanwhile may predate them. */
  const volInFlight = useRef(0)

  const refreshVolume = useCallback(() => {
    const { volumeKey: key, fixedVolumeReason: fixed } = latest.current
    const seq = volSeq.current
    const { source } = latest.current
    if (fixed !== null || source === 'demo' || volInFlight.current > 0) return
    const current = () => latest.current.volumeKey === key && volSeq.current === seq && volInFlight.current === 0
    invokeVolume(source).then(
      (percent) => {
        // A change sent meanwhile wins over this (older) reading.
        if (current()) setVol({ key, percent, reason: null })
      },
      (err: unknown) => {
        // Rate-limited: try again later; it says nothing about whether volume can be changed.
        if (isRateLimited(err)) return
        if (current())
          setVol({ key, percent: null, reason: typeof err === 'string' ? err : "Couldn't read Spotify's volume" })
      },
    )
  }, [])

  useEffect(() => {
    refreshVolume()
  }, [volumeKey, fixedVolumeReason, refreshVolume])

  const setVolume = useCallback(
    async (percent: number): Promise<number | null> => {
      const { volumeKey: key, fixedVolumeReason: fixed } = latest.current
      const { source } = latest.current
      if (fixed !== null || source === 'demo' || !Number.isFinite(percent)) return null
      const seq = ++volSeq.current
      volInFlight.current++
      let result: number | null = null
      let failure: unknown = null
      try {
        result = await invokeVolume(source, Math.round(Math.max(0, Math.min(100, percent))))
      } catch (err) {
        failure = err ?? 'error'
      }
      volInFlight.current--
      if (failure === null) {
        if (latest.current.volumeKey === key && volSeq.current === seq) setVol({ key, percent: result, reason: null })
        setError(null)
        return result
      }
      setError(typeof failure === 'string' ? failure : "Couldn't change Spotify's volume.")
      // Find out where it actually is (and whether it can be changed at all).
      if (!isRateLimited(failure) && latest.current.volumeKey === key && volSeq.current === seq) refreshVolume()
      return null
    },
    [refreshVolume],
  )
  const volCurrent = vol.key === volumeKey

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
    volume: fixedVolumeReason === null && volCurrent ? vol.percent : null,
    volumeReason: fixedVolumeReason ?? (volCurrent ? vol.reason : null),
    setVolume,
    refreshVolume,
    error: error ?? notice,
  }
}
