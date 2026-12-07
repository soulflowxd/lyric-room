import { useEffect, useRef } from 'react'
import { useAudioRef } from '../lib/audio'
import { getVizSpeed } from '../lib/speed'
import type { Palette } from '../lib/types'

/** Edge-only mask: the layer is visible near the window edges and fades out inward. */
const EDGE_MASK = [
  'linear-gradient(to right, #000, transparent var(--w), transparent calc(100% - var(--w)), #000)',
  'linear-gradient(to bottom, #000, transparent var(--w), transparent calc(100% - var(--w)), #000)',
].join(', ')

/** "Flow" mask: a bright line right at the edge (--line) with a soft spill inward (--w). */
const LINE_MASK = [
  'linear-gradient(to right, #000, #000 var(--line), rgb(0 0 0 / 0.35) calc(var(--line) + 1px), transparent var(--w), transparent calc(100% - var(--w)), rgb(0 0 0 / 0.35) calc(100% - var(--line) - 1px), #000 calc(100% - var(--line)), #000)',
  'linear-gradient(to bottom, #000, #000 var(--line), rgb(0 0 0 / 0.35) calc(var(--line) + 1px), transparent var(--w), transparent calc(100% - var(--w)), rgb(0 0 0 / 0.35) calc(100% - var(--line) - 1px), #000 calc(100% - var(--line)), #000)',
].join(', ')

const RAINBOW = 'conic-gradient(#ff3b5c, #ff9f1c, #ffe14a, #3ddc84, #22d3ee, #4f7cff, #b15cff, #ff3b5c)'
/** One full turn of the rainbow, at normal loudness. */
const SPIN_MS = 7000
/** One lap of the flow light around the frame, at normal loudness. */
const FLOW_MS = 9000

/** Runs of light for "flow": uneven lobes, so it reads as light travelling round the edge, not a wheel. */
const flowGradient = (c: string) =>
  `conic-gradient(transparent 0deg, ${c} 30deg, transparent 72deg, transparent 140deg, ${c} 168deg, ${c} 182deg, transparent 230deg, transparent 280deg, ${c} 304deg, transparent 336deg)`

export type GlowStyle = 'song' | 'rainbow' | 'flow'

/**
 * Light hugging the window edges, breathing with the bass and flaring on beats.
 * - "song": a soft glow in the song's colours.
 * - "rainbow": a full spectrum slowly turning around the frame.
 * - "flow": a thin line of light whose bright runs travel around the frame, faster when the
 *   music is loud.
 * Turning modes hold still under prefers-reduced-motion and follow "Visualizer speed".
 * Purely decorative: pointer-events none, never covers lyrics.
 * Follows the frame's rounded corners through `--frame-radius` (set by the window or the
 * miniplayer card), so the light hugs the real edge instead of a square that gets clipped.
 */
export function EdgeGlow({ palette, mode }: { palette: Palette; mode: GlowStyle }) {
  const ref = useRef<HTMLDivElement>(null)
  const audio = useAudioRef()
  const spinRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    // Turning modes: an oversized conic layer rotated by the compositor, so there is no
    // per-frame gradient repaint and no React re-render.
    const spin = spinRef.current?.animate([{ rotate: '0turn' }, { rotate: '1turn' }], {
      duration: mode === 'flow' ? FLOW_MS : SPIN_MS,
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
      // The light turns faster when the music is loud (only nudged on real changes).
      if (spin && !reduce) {
        const want = (1 + a.level * (mode === 'flow' ? 2.5 : 1.5)) * getVizSpeed()
        // Relative threshold, so very slow speeds settle on the asked rate too.
        if (Math.abs(want - rate) > 0.05 * want) {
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
  }, [audio, mode])

  if (mode !== 'song') {
    const flow = mode === 'flow'
    // Flow uses the song's highlight pushed toward white, so it reads as light rather than paint.
    const light = `color-mix(in srgb, ${palette.highlight} 40%, white)`
    return (
      <div
        ref={ref}
        aria-hidden
        className="pointer-events-none fixed inset-0 z-20 overflow-hidden"
        style={
          {
            '--g': 0.4,
            '--line': 'calc(2px + 2px * var(--g))',
            '--w': flow ? 'calc(24px + 48px * var(--g))' : 'calc(40px + 72px * var(--g))',
            borderRadius: 'var(--frame-radius, 0px)',
            opacity: flow ? 'calc(0.6 + 0.4 * var(--g))' : 'calc(0.35 + 0.65 * var(--g))',
            WebkitMaskImage: flow ? LINE_MASK : EDGE_MASK,
            maskImage: flow ? LINE_MASK : EDGE_MASK,
            // Flow: a faint steady line all the way round, like the edge of a lit screen.
            boxShadow: flow ? `inset 0 0 0 1px color-mix(in srgb, ${light} 35%, transparent)` : undefined,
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
            background: flow ? flowGradient(light) : RAINBOW,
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
