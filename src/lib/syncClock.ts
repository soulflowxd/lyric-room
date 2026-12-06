/**
 * A playback clock that extrapolates from the last sample and eases small corrections in
 * instead of jumping. Pure functions so they can be checked without React or Tauri.
 *
 * Used for Spotify on another device, where each poll brings a slightly better estimate:
 * a jump of a few tens of ms per second would make the word highlight stutter, and a jump
 * backwards would re-light words already sung.
 */

export type ClockSample = { positionMs: number; updatedAtMs: number; playing: boolean }

export type SyncClock = ClockSample & {
  /** Correction still being eased out: `slewDeltaMs` at `slewFromMs`, linearly down to 0 over `slewDurMs`. */
  slewFromMs: number
  slewDurMs: number
  slewDeltaMs: number
}

/** Corrections bigger than this jump instead of easing (the estimator snaps on seeks anyway). */
export const SLEW_LIMIT_MS = 1500
/** Shortest easing; long enough to hide a step, short enough to stay in sync. */
export const MIN_SLEW_MS = 300
/**
 * Easing never takes the clock's rate outside 1 ± this, so it never runs backwards and
 * never races. Duration grows with the correction to respect it.
 */
export const MAX_RATE_CHANGE = 0.5

export const fromSample = (s: ClockSample, nowMs: number): SyncClock => ({
  positionMs: s.positionMs,
  updatedAtMs: s.updatedAtMs,
  playing: s.playing,
  slewFromMs: nowMs,
  slewDurMs: 0,
  slewDeltaMs: 0,
})

/** Position at `nowMs`. */
export function readClock(c: SyncClock, nowMs: number): number {
  if (!c.playing) return c.positionMs
  let p = c.positionMs + (nowMs - c.updatedAtMs)
  if (c.slewDurMs > 0) {
    const k = Math.max(0, (nowMs - c.slewFromMs) / c.slewDurMs)
    if (k < 1) p += c.slewDeltaMs * (1 - k)
  }
  return p
}

/**
 * Moves the clock to a new sample. With `snap` (new track, play/pause, seek), or when the
 * difference is large, it jumps; otherwise the shown position glides from where it is now
 * to the new estimate, staying continuous and monotonic.
 */
export function retarget(prev: SyncClock | null, next: ClockSample, nowMs: number, snap: boolean): SyncClock {
  const target = fromSample(next, nowMs)
  if (snap || !prev || !prev.playing || !next.playing) return target
  const delta = readClock(prev, nowMs) - readClock(target, nowMs)
  if (Math.abs(delta) < 1 || Math.abs(delta) > SLEW_LIMIT_MS) return target
  return { ...target, slewDurMs: Math.max(MIN_SLEW_MS, Math.abs(delta) / MAX_RATE_CHANGE), slewDeltaMs: delta }
}
