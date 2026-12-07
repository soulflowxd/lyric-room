import { useEffect, useRef } from 'react'
import { useAudioRef } from '../lib/audio'
import type { Palette } from '../lib/types'

/** Edge-only mask: the layer is visible near the window edges and fades out inward. */
const EDGE_MASK = [
  'linear-gradient(to right, #000, transparent var(--w), transparent calc(100% - var(--w)), #000)',
  'linear-gradient(to bottom, #000, transparent var(--w), transparent calc(100% - var(--w)), #000)',
].join(', ')

const RAINBOW = 'conic-gradient(#ff3b5c, #ff9f1c, #ffe14a, #3ddc84, #22d3ee, #4f7cff, #b15cff, #ff3b5c)'
/** One full turn of the rainbow, at normal loudness. */
const SPIN_MS = 7000

/**
 * Soft light hugging the window edges, breathing with the bass and flaring on beats.
 * "song" mode uses the song's colours; "rainbow" mode slowly rotates a full spectrum around the
 * frame (paused under prefers-reduced-motion).
 * Purely decorative: pointer-events none, never covers lyrics.
 * Follows the frame's rounded corners through `--frame-radius` (set by the window or the
 * miniplayer card), so the light hugs the real edge instead of a square that gets clipped.
 */
export function EdgeGlow({ palette, rainbow }: { palette: Palette; rainbow?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const audio = useAudioRef()
  const spinRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    // Rainbow: an oversized conic layer turned by the compositor (one full turn every ~7 s),
    // so there is no per-frame gradient repaint and no React re-render.
    const spin = spinRef.current?.animate([{ rotate: '0turn' }, { rotate: '1turn' }], {
      duration: SPIN_MS,
      iterations: Infinity,
      easing: 'linear',
    })
    const applyMotion = () => {
      if (!spin) return
      if (mq.matches) spin.pause()
      else spin.play()
    }
    applyMotion()
    mq.addEventListener('change', applyMotion)

    let raf = 0
    let level = 0
    let rate = 1
    const tick = () => {
      const a = audio.current
      const reduce = mq.matches
      // Smooth toward bass + a beat kick; reduced motion keeps a calm steady glow.
      const target = reduce ? 0.45 : 0.3 + a.bass * 0.5 + a.beat * 0.35
      level += (target - level) * 0.18
      el.style.setProperty('--g', level.toFixed(3))
      // The rainbow turns a little faster when the music is loud (only nudged on real changes).
      if (spin && !reduce) {
        const want = 1 + a.level * 1.5
        if (Math.abs(want - rate) > 0.05) {
          rate += (want - rate) * 0.2
          spin.updatePlaybackRate(rate)
        }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      mq.removeEventListener('change', applyMotion)
      spin?.cancel()
    }
  }, [audio, rainbow])

  if (rainbow) {
    return (
      <div
        ref={ref}
        aria-hidden
        className="pointer-events-none fixed inset-0 z-20 overflow-hidden"
        style={
          {
            '--g': 0.4,
            '--w': 'calc(40px + 72px * var(--g))',
            borderRadius: 'var(--frame-radius, 0px)',
            opacity: 'calc(0.35 + 0.65 * var(--g))',
            WebkitMaskImage: EDGE_MASK,
            maskImage: EDGE_MASK,
          } as React.CSSProperties
        }
      >
        {/* Square big enough to cover the window at any rotation (150vmax > the diagonal), centred. */}
        <div
          ref={spinRef}
          style={{
            position: 'absolute',
            left: '50%',
            top: '50%',
            width: '150vmax',
            height: '150vmax',
            marginLeft: '-75vmax',
            marginTop: '-75vmax',
            background: RAINBOW,
            willChange: 'rotate',
          }}
        />
      </div>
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
          borderRadius: 'var(--frame-radius, 0px)',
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
