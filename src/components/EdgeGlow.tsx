import { useEffect, useRef } from 'react'
import { useAudioRef } from '../lib/audio'
import type { Palette } from '../lib/types'

/** Edge-only mask: the layer is visible near the window edges and fades out inward. */
const EDGE_MASK = [
  'linear-gradient(to right, #000, transparent var(--w), transparent calc(100% - var(--w)), #000)',
  'linear-gradient(to bottom, #000, transparent var(--w), transparent calc(100% - var(--w)), #000)',
].join(', ')

/**
 * Soft light hugging the window edges, breathing with the bass and flaring on beats.
 * "song" mode uses the song's colours; "rainbow" mode slowly rotates a full spectrum.
 * Purely decorative: pointer-events none, never covers lyrics.
 */
export function EdgeGlow({ palette, rainbow }: { palette: Palette; rainbow?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const audio = useAudioRef()

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    let raf = 0
    let level = 0
    let angle = 0
    let prev = performance.now()
    const tick = (now: number) => {
      const dt = Math.min(64, now - prev)
      prev = now
      const a = audio.current
      // Smooth toward bass + a beat kick; reduced motion keeps a calm steady glow.
      const target = reduce ? 0.45 : 0.3 + a.bass * 0.5 + a.beat * 0.35
      level += (target - level) * 0.18
      // Rainbow drifts around the frame, a little faster when the music is loud.
      if (!reduce) angle = (angle + dt * (0.02 + a.level * 0.05)) % 360
      el.style.setProperty('--g', level.toFixed(3))
      el.style.setProperty('--a', `${angle.toFixed(1)}deg`)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [audio])

  if (rainbow) {
    return (
      <div
        ref={ref}
        aria-hidden
        className="pointer-events-none fixed inset-0 z-20"
        style={
          {
            '--g': 0.4,
            '--a': '0deg',
            '--w': 'calc(40px + 72px * var(--g))',
            background:
              'conic-gradient(from var(--a), #ff3b5c, #ff9f1c, #ffe14a, #3ddc84, #22d3ee, #4f7cff, #b15cff, #ff3b5c)',
            opacity: 'calc(0.35 + 0.65 * var(--g))',
            WebkitMaskImage: EDGE_MASK,
            maskImage: EDGE_MASK,
          } as React.CSSProperties
        }
      />
    )
  }

  const a = palette.highlight
  const b = palette.accent
  return (
    <div
      ref={ref}
      aria-hidden
      className="pointer-events-none fixed inset-0 z-20"
      style={
        {
          '--g': 0.4,
          boxShadow: [
            `inset 0 0 0 1px color-mix(in srgb, ${a} 70%, transparent)`,
            `inset 0 0 calc(24px + 40px * var(--g)) calc(2px + 8px * var(--g)) color-mix(in srgb, ${a} calc(var(--g) * 90%), transparent)`,
            `inset 0 0 calc(96px + 120px * var(--g)) calc(8px + 24px * var(--g)) color-mix(in srgb, ${b} calc(var(--g) * 70%), transparent)`,
          ].join(', '),
        } as React.CSSProperties
      }
    />
  )
}
