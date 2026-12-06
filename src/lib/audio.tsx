import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react'
import { useClock } from './clock'

export const BAND_COUNT = 16

/**
 * One analysis frame of the system audio (or a synthetic stand-in).
 * All values are 0..1 and already smoothed; read them inside your own rAF loop.
 */
export type AudioFrame = {
  /** Log-spaced spectrum, low → high, length BAND_COUNT. */
  bands: number[]
  /** Overall loudness. */
  level: number
  bass: number
  mid: number
  treble: number
  /** Jumps to 1 on a detected beat (bass onset) and decays toward 0 over ~250ms. */
  beat: number
  /** true when the data comes from real system audio; false = synthetic pulse. */
  live: boolean
}

const silent = (): AudioFrame => ({
  bands: new Array(BAND_COUNT).fill(0),
  level: 0,
  bass: 0,
  mid: 0,
  treble: 0,
  beat: 0,
  live: false,
})

const AudioContext_ = createContext<{ current: AudioFrame }>({ current: silent() })

/** Ref to the latest frame. Does NOT re-render; read `.current` inside requestAnimationFrame. */
export const useAudioRef = () => useContext(AudioContext_)

type RustFrame = { bands: number[]; level: number; bass: number; mid: number; treble: number; beat: boolean }

/** Synthetic music-ish signal at 112 BPM so visuals still move in demo mode or without loopback audio. */
function synth(tMs: number, playing: boolean): AudioFrame {
  if (!playing) return silent()
  const beatMs = 60_000 / 112
  const phase = (tMs % beatMs) / beatMs
  const kick = Math.exp(-phase * 7)
  const sway = 0.5 + 0.5 * Math.sin(tMs / 1900)
  const bands = Array.from({ length: BAND_COUNT }, (_, i) => {
    const x = i / (BAND_COUNT - 1)
    const base = (1 - x) * 0.55 * kick + 0.25 * sway * Math.exp(-((x - 0.45) ** 2) / 0.05)
    const shimmer = 0.12 * x * (0.5 + 0.5 * Math.sin(tMs / 90 + i * 1.7))
    return Math.min(1, base + shimmer + 0.04)
  })
  const avg = (a: number, b: number) => bands.slice(a, b).reduce((s, v) => s + v, 0) / (b - a)
  return { bands, level: avg(0, BAND_COUNT), bass: avg(0, 3), mid: avg(3, 10), treble: avg(10, 16), beat: kick, live: false }
}

export function AudioProvider({ children, playing, enabled }: { children: ReactNode; playing: boolean; enabled: boolean }) {
  const ref = useRef<AudioFrame>(silent())
  const lastLive = useRef(0)
  const getTime = useClock()
  const playingRef = useRef(playing)
  playingRef.current = playing

  // Real frames from Rust (WASAPI loopback).
  useEffect(() => {
    if (!enabled || !('__TAURI_INTERNALS__' in window)) return
    let un: (() => void) | undefined
    let disposed = false
    import('@tauri-apps/api/event').then(({ listen }) =>
      listen<RustFrame>('audio-frame', (e) => {
        const f = e.payload
        lastLive.current = performance.now()
        const prevBeat = ref.current.beat
        ref.current = { ...f, beat: f.beat ? 1 : prevBeat, live: true }
      }).then((u) => (disposed ? u() : (un = u))),
    )
    return () => {
      disposed = true
      un?.()
    }
  }, [enabled])

  // Beat decay + synthetic fallback when no live frames arrive.
  useEffect(() => {
    let raf = 0
    let prev = performance.now()
    const tick = (now: number) => {
      const dt = now - prev
      prev = now
      // Synthetic pulse whenever real audio isn't arriving (capture off, silence, or no loopback),
      // so gallery thumbnails and demo mode still move.
      if (!enabled || now - lastLive.current > 800) {
        ref.current = synth(getTime(), playingRef.current)
      } else {
        ref.current.beat = Math.max(0, ref.current.beat - dt / 250)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [enabled, getTime])

  return <AudioContext_.Provider value={ref}>{children}</AudioContext_.Provider>
}
