import { useEffect, useRef } from 'react'
import { useAudioRef } from '../lib/audio'
import { getVizSpeed } from '../lib/speed'
import type { Palette } from '../lib/types'

/**
 * Edge-only mask: visible at the window edges, fading out over --w.
 * Built as "everything except the middle", where the middle is the horizontal fade intersected
 * with the vertical one. Simply stacking the two edge fades would double up where they meet,
 * leaving a brighter square in every corner; this way each corner fades evenly like the edges.
 */
const EDGE_FADE: React.CSSProperties = (() => {
  const image = [
    'linear-gradient(#000 0 0)',
    'linear-gradient(to right, transparent, #000 var(--w), #000 calc(100% - var(--w)), transparent)',
    'linear-gradient(to bottom, transparent, #000 var(--w), #000 calc(100% - var(--w)), transparent)',
  ].join(', ')
  return {
    WebkitMaskImage: image,
    maskImage: image,
    // Bottom up: vertical, intersected with horizontal (the middle), then the full layer minus that.
    WebkitMaskComposite: 'xor, source-in, source-over',
    maskComposite: 'exclude, intersect, add',
  }
})()

/**
 * "Flow" line: everything but the content box, i.e. a ring as thick as the padding (--line).
 * Unlike straight gradients, the ring bends with the rounded corners instead of being cut off.
 */
const RING_STYLE: React.CSSProperties = {
  padding: 'var(--line)',
  WebkitMaskImage: 'linear-gradient(#000 0 0), linear-gradient(#000 0 0)',
  maskImage: 'linear-gradient(#000 0 0), linear-gradient(#000 0 0)',
  WebkitMaskClip: 'content-box, border-box',
  maskClip: 'content-box, border-box',
  WebkitMaskComposite: 'xor',
  maskComposite: 'exclude',
}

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
  // Flow has two turning layers (spill and line) that must stay in step; rainbow has one.
  const spinRefs = useRef<(HTMLDivElement | null)[]>([])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    // Turning modes: an oversized conic layer rotated by the compositor, so there is no
    // per-frame gradient repaint and no React re-render.
    const spins = spinRefs.current
      .filter((s): s is HTMLDivElement => s !== null)
      .map((s) =>
        s.animate([{ rotate: '0turn' }, { rotate: '1turn' }], {
          duration: mode === 'flow' ? FLOW_MS : SPIN_MS,
          iterations: Infinity,
          easing: 'linear',
        }),
      )
    const spin = spins.length > 0
    const applyMotion = () => {
      for (const s of spins) {
        if (mq.matches) s.pause()
        else s.play()
      }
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
          for (const s of spins) s.updatePlaybackRate(rate)
        }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      mq.removeEventListener('change', applyMotion)
      for (const s of spins) s.cancel()
    }
  }, [audio, mode])

  if (mode !== 'song') {
    const flow = mode === 'flow'
    // Flow uses the song's highlight pushed toward white, so it reads as light rather than paint.
    const light = `color-mix(in srgb, ${palette.highlight} 40%, white)`
    const background = flow ? flowGradient(light) : RAINBOW
    // Square big enough to cover the window at any rotation (150vmax > the diagonal), centred.
    const spinner = (i: number) => (
      <div
        ref={(n) => {
          spinRefs.current[i] = n
        }}
        style={{
          position: 'absolute',
          left: '50%',
          top: '50%',
          width: '150vmax',
          height: '150vmax',
          marginLeft: '-75vmax',
          marginTop: '-75vmax',
          background,
          willChange: 'rotate',
        }}
      />
    )
    const layer = 'absolute inset-0 overflow-hidden rounded-[inherit]'
    return (
      <div
        ref={ref}
        aria-hidden
        className="pointer-events-none fixed inset-0 z-20 overflow-hidden"
        style={
          {
            '--g': 0.4,
            // Fixed: it's the ring's padding, so changing it per frame would mean a layout pass per frame.
            // The beat shows through the opacity instead.
            '--line': '3px',
            '--w': flow ? 'calc(24px + 48px * var(--g))' : 'calc(40px + 72px * var(--g))',
            borderRadius: 'var(--frame-radius, 0px)',
            opacity: flow ? 'calc(0.6 + 0.4 * var(--g))' : 'calc(0.35 + 0.65 * var(--g))',
            ...(flow ? {} : EDGE_FADE),
            // Flow: a faint steady line all the way round, like the edge of a lit screen.
            boxShadow: flow ? `inset 0 0 0 1px color-mix(in srgb, ${light} 35%, transparent)` : undefined,
          } as React.CSSProperties
        }
      >
        {flow ? (
          <>
            <div className={layer} style={{ ...EDGE_FADE, opacity: 0.35 }}>
              {spinner(0)}
            </div>
            <div className={layer} style={RING_STYLE}>
              {spinner(1)}
            </div>
          </>
        ) : (
          spinner(0)
        )}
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
