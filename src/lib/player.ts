import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { demoTrack, sampleTrack } from './demo'
import { isSecondScreen } from './screen'
import { getRemoteSyncMs } from './settings'
import type { RemotePlaying, SpotifyRemote } from './spotify'
import { fromSample, readClock, retarget, type SyncClock } from './syncClock'

/** Local corrections up to this size glide; bigger ones (a seek) jump. */
const LOCAL_GLIDE_MAX_MS = 400
import type { Track } from './types'

/** Which transport controls this computer's player accepts (from media.rs). */
export type LocalControls = { playPause: boolean; next: boolean; previous: boolean; seek: boolean }

/** Shape emitted by the Rust media-session reader (src-tauri/src/media.rs). */
type NowPlaying = {
  sourceApp: string
  isSpotify: boolean
  title: string
  artist: string
  album: string
  durationMs: number
  positionMs: number
  updatedAtMs: number
  playing: boolean
  controls: LocalControls
}
type Art = { key: string; dataUrl: string }

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

/** Where the current track comes from: this PC's Spotify app, Spotify on another device, or the demo. */
export type Source = 'local' | 'remote' | 'demo'

export type PlayerState = {
  /** 'live' = a real player is reporting; 'demo' = built-in preview track. */
  mode: 'live' | 'demo'
  source: Source
  track: Track
  playing: boolean
  sourceApp: string | null
  isSpotify: boolean
  /** Name of the remote device (e.g. a phone) when source is 'remote'. */
  device: string | null
}

type ClockBase = SyncClock & {
  source?: Source
  /** Track (and, for remote, estimator epoch) the base came from. A change means jump, not glide. */
  remoteKey?: string
  epoch?: number
}

/** The source this window is showing, for UI outside the player (e.g. the phone sync control). */
let activeSource: Source = 'demo'
const sourceListeners = new Set<() => void>()
function setActiveSource(s: Source) {
  if (s === activeSource) return
  activeSource = s
  sourceListeners.forEach((l) => l())
}
const subscribeSource = (l: () => void) => {
  sourceListeners.add(l)
  return () => sourceListeners.delete(l)
}
export const useActiveSource = (): Source => useSyncExternalStore(subscribeSource, () => activeSource)

/** How long a new choice of source must hold before we switch, so one odd sample doesn't flicker the view. */
const SWITCH_GRACE_MS = 1500

/**
 * The demo song's clock: when it (virtually) started, or where it's paused. Shared with the
 * second screen through localStorage, so both windows show the same line and either one
 * can pause or seek it (the `storage` event tells the other window).
 */
type DemoClock = { epoch: number; pausedAt: number | null }
const DEMO_CLOCK_KEY = 'lyricroom.demoClock'

function readDemoClock(): DemoClock | null {
  try {
    const v = JSON.parse(localStorage.getItem(DEMO_CLOCK_KEY) ?? 'null') as Partial<DemoClock> | null
    const epoch = Number(v?.epoch)
    const pausedAt = v?.pausedAt == null ? null : Number(v.pausedAt)
    if (!Number.isFinite(epoch) || epoch <= 0 || epoch > Date.now()) return null
    if (pausedAt !== null && !(Number.isFinite(pausedAt) && pausedAt >= 0)) return null
    return { epoch, pausedAt }
  } catch {
    return null
  }
}

// The main window starts the demo from the top; the second screen joins wherever it is.
let demoClock: DemoClock = (isSecondScreen && readDemoClock()) || { epoch: Date.now(), pausedAt: null }
const demoListeners = new Set<() => void>()
function setDemoClock(next: DemoClock, persist = true) {
  demoClock = next
  if (persist) localStorage.setItem(DEMO_CLOCK_KEY, JSON.stringify(next))
  demoListeners.forEach((l) => l())
}
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== DEMO_CLOCK_KEY) return
    const next = readDemoClock()
    if (next) setDemoClock(next, false)
  })
}
const subscribeDemo = (l: () => void) => {
  demoListeners.add(l)
  return () => demoListeners.delete(l)
}

const mod = (a: number, n: number) => ((a % n) + n) % n
const demoPosition = (durationMs: number) =>
  mod(demoClock.pausedAt ?? Date.now() - demoClock.epoch, durationMs)

/** Play/pause and seek for the demo song (it loops; there is no next track). */
export const demoControls = {
  toggle(durationMs: number) {
    const now = Date.now()
    if (demoClock.pausedAt === null) setDemoClock({ ...demoClock, pausedAt: demoPosition(durationMs) })
    else setDemoClock({ epoch: now - demoClock.pausedAt, pausedAt: null })
  },
  seek(ms: number, durationMs: number) {
    const pos = Math.max(0, Math.min(durationMs - 1, Math.round(ms)))
    if (demoClock.pausedAt === null) setDemoClock({ epoch: Date.now() - pos, pausedAt: null })
    else setDemoClock({ ...demoClock, pausedAt: pos })
  },
}

const keyOf = (np: { title: string; artist: string }) => `${np.title}\u001f${np.artist}`

function toTrack(np: NowPlaying | RemotePlaying, art: Art | null): Track {
  const key = keyOf(np)
  return {
    id: key,
    title: np.title,
    artist: np.artist,
    album: np.album,
    artUrl: art && art.key === key ? art.dataUrl : null,
    durationMs: np.durationMs,
  }
}

/**
 * Priority: this PC's Spotify while it plays (most accurate, real audio) → Spotify on another
 * device (playing, or paused on a track) → this PC's Spotify paused → demo.
 */
function pickSource(local: NowPlaying | null, remote: RemotePlaying | null): Source {
  if (local?.playing) return 'local'
  if (remote) return 'remote'
  if (local) return 'local'
  return 'demo'
}

/** Follows `desired`, but only after it has held for SWITCH_GRACE_MS. */
function useStickySource(desired: Source): Source {
  const [sticky, setSticky] = useState<Source>(desired)
  useEffect(() => {
    if (desired === sticky) return
    const t = setTimeout(() => setSticky(desired), SWITCH_GRACE_MS)
    return () => clearTimeout(t)
  }, [desired, sticky])
  return sticky
}

/**
 * Follows the system "now playing" session through Tauri, plus Spotify on other devices when signed in.
 * Falls back to the demo track when nothing is playing, outside Tauri, or when forced.
 * `sampleFailed`: the sample song's lyrics couldn't be fetched, so demo the built-in song instead.
 */
export function usePlayer(forceDemo: boolean, sampleFailed = false, remote?: Pick<SpotifyRemote, 'now' | 'art'>) {
  const [now, setNow] = useState<NowPlaying | null>(null)
  const [art, setArt] = useState<Art | null>(null)
  const clock = useRef<ClockBase>(fromSample({ positionMs: 0, updatedAtMs: Date.now(), playing: true }, Date.now()))
  const demoPaused = useSyncExternalStore(subscribeDemo, () => demoClock.pausedAt !== null)
  useEffect(() => {
    if (isSecondScreen) return
    setDemoClock(demoClock)
    localStorage.removeItem('lyricroom.demoEpoch') // replaced by DEMO_CLOCK_KEY in v0.4
  }, [])
  /** Last sample folded into `clock`, so the base is only recomputed when a new sample arrives. */
  const sampleRef = useRef<NowPlaying | RemotePlaying | null>(null)

  useEffect(() => {
    if (!isTauri) return
    let disposed = false
    const unlisten: (() => void)[] = []
    ;(async () => {
      const { invoke } = await import('@tauri-apps/api/core')
      const { listen } = await import('@tauri-apps/api/event')
      const u1 = await listen<NowPlaying | null>('now-playing', (e) => setNow(e.payload))
      const u2 = await listen<Art>('now-playing-art', (e) => setArt(e.payload))
      if (disposed) {
        u1()
        u2()
        return
      }
      unlisten.push(u1, u2)
      const snap = await invoke<{ now: NowPlaying | null; art: Art | null }>('get_now_playing')
      if (!disposed) {
        setNow(snap.now)
        setArt(snap.art)
      }
    })().catch((err) => console.error('player bridge failed', err))
    return () => {
      disposed = true
      unlisten.forEach((u) => u())
    }
  }, [])

  const remoteNow = remote?.now ?? null
  const desired = pickSource(now, remoteNow)
  const sticky = useStickySource(desired)
  // Keep the previous source during the grace period, unless it has nothing to show at all.
  const sampleOf = (s: Source) => (s === 'local' ? now : s === 'remote' ? remoteNow : null)
  const source: Source = forceDemo ? 'demo' : sampleOf(sticky) ? sticky : desired
  const sample = sampleOf(source)
  const live = sample !== null
  useEffect(() => setActiveSource(source), [source])

  // Keep the extrapolation base in a ref so getTime stays stable across renders.
  // If the player resumes without refreshing its timestamp, extrapolating from the old
  // timestamp would jump ahead by the paused duration, so restart the clock from now.
  if (sample && sampleRef.current !== sample) {
    sampleRef.current = sample
    const prev = clock.current
    const nowMs = Date.now()
    if (source === 'remote' && 'syncEpoch' in sample) {
      // Rust sends a filtered estimate stamped just before emitting. Glide into small
      // corrections; jump on a new track, a new estimator epoch (seek, play/pause) or a
      // switch from another source.
      const remoteKey = `${sample.trackId}:${sample.durationMs}`
      const snap = prev.source !== 'remote' || prev.remoteKey !== remoteKey || prev.epoch !== sample.syncEpoch
      clock.current = { ...retarget(prev, sample, nowMs, snap), source, remoteKey, epoch: sample.syncEpoch }
    } else {
      // Only compare timestamps from the same source: local and remote clocks aren't comparable.
      const resumedStale =
        prev.source === source && sample.playing && !prev.playing && sample.updatedAtMs <= prev.updatedAtMs
      // Glide into small corrections (the backend sends anything over 150ms off) so lines don't
      // flick back and forth; a new track, play/pause or a seek (too far to glide) still jumps.
      const localKey = `${sample.title}|${sample.artist}|${sample.durationMs}`
      // Local samples carry no seek marker, so anything bigger than drift is treated as a seek.
      const next = { positionMs: sample.positionMs, updatedAtMs: resumedStale ? nowMs : sample.updatedAtMs, playing: sample.playing }
      const far = Math.abs(readClock(prev, nowMs) - readClock(fromSample(next, nowMs), nowMs)) > LOCAL_GLIDE_MAX_MS
      const snap = far || resumedStale || prev.source !== source || prev.remoteKey !== localKey
      clock.current = {
        ...retarget(prev, next, nowMs, snap),
        source,
        remoteKey: localKey,
      }
    }
  }

  const demo = sampleFailed ? demoTrack : sampleTrack
  let state: PlayerState
  if (source === 'remote' && remoteNow) {
    state = {
      mode: 'live',
      source,
      track: toTrack(remoteNow, remote?.art ?? null),
      playing: remoteNow.playing,
      sourceApp: 'Spotify',
      isSpotify: true,
      device: remoteNow.device,
    }
  } else if (source === 'local' && now) {
    state = {
      mode: 'live',
      source,
      track: toTrack(now, art),
      playing: now.playing,
      sourceApp: now.sourceApp,
      isSpotify: now.isSpotify,
      device: null,
    }
  } else {
    state = { mode: 'demo', source: 'demo', track: demo, playing: !demoPaused, sourceApp: null, isSpotify: false, device: null }
  }

  /**
   * Position in ms, without the per-song offset. For Spotify on another device it includes
   * the global "phone sync" offset (positive = lyrics later), which covers the device's
   * constant audio latency (e.g. Bluetooth) relative to what Spotify reports.
   */
  const getPosition =
    live && sample
      ? () => {
          const c = clock.current
          let p = readClock(c, Date.now())
          if (c.source === 'remote') p = Math.max(0, p - getRemoteSyncMs())
          return sample.durationMs > 0 ? Math.min(p, sample.durationMs) : p
        }
      : () => demoPosition(demo.durationMs)

  return {
    state,
    getPosition,
    hasPlayer: now !== null || remoteNow !== null,
    /** Controls this computer's player accepts, when it's the source. */
    localControls: source === 'local' && now ? (now.controls ?? null) : null,
  }
}
