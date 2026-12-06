import { useRef } from 'react'
import type { VisualizerDef, VisualizerProps } from '../lib/types'
import { canvasStyle, clear, mix, rgba, toRgb, useCanvasLoop } from './canvas'

const RINGS = 28
const SPACING = 1 / RINGS

function roundedSquare(ctx: CanvasRenderingContext2D, half: number, radius: number) {
  const r = Math.min(radius, half)
  ctx.beginPath()
  ctx.moveTo(-half + r, -half)
  ctx.arcTo(half, -half, half, half, r)
  ctx.arcTo(half, half, -half, half, r)
  ctx.arcTo(-half, half, -half, -half, r)
  ctx.arcTo(-half, -half, half, -half, r)
  ctx.closePath()
}

function Tunnel(props: VisualizerProps) {
  const s = useRef({ travel: 0, twist: 0 })
  const ref = useCanvasLoop(props, (f) => {
    const { ctx, w, h, t, dt, audio, palette, overlay, preview, beat } = f
    clear(f)
    const st = s.current
    st.travel += dt * (0.12 + 0.55 * audio.level + 0.25 * audio.bass)
    st.twist += dt * (0.05 + 0.4 * beat)

    const hi = toRgb(palette.highlight)
    const ac = toRgb(palette.accent)
    const cx = w / 2 + Math.sin(t * 0.21) * w * 0.04
    const cy = h / 2 + Math.cos(t * 0.17) * h * 0.04
    const base = Math.max(w, h) * 0.08
    const rings = preview ? 16 : RINGS
    const offset = st.travel % SPACING

    ctx.globalCompositeOperation = overlay ? 'source-over' : 'lighter'
    // Far to near so near rings draw on top.
    for (let i = rings - 1; i >= 0; i--) {
      const z = i * SPACING + (SPACING - offset) // 0..1, smaller = closer
      if (z <= 0.02) continue
      const scale = 1 / (z * 3)
      const half = base * scale
      if (half > Math.max(w, h) * 1.6) continue
      const index = Math.floor(st.travel / SPACING) + i
      const fade = Math.min(1, (1 - z) * 1.6) * Math.min(1, z * 6)
      const colour = mix(hi, ac, 0.5 + 0.5 * Math.sin(index * 0.45 + t * 0.6))
      const band = audio.bands[index % audio.bands.length] ?? 0
      const alpha = fade * (overlay ? 0.35 : 0.55) * (0.5 + 0.5 * audio.level + 0.4 * band)

      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(st.twist + z * 0.9 * Math.sin(t * 0.3))
      roundedSquare(ctx, half, half * (0.25 + 0.25 * Math.sin(index * 0.7)))
      ctx.lineWidth = Math.max(0.75, half * (0.012 + 0.03 * audio.bass) * (preview ? 0.7 : 1))
      ctx.strokeStyle = rgba(colour, alpha)
      ctx.stroke()
      ctx.restore()
    }

    // Core glow at the vanishing point.
    if (!overlay) {
      ctx.globalCompositeOperation = 'lighter'
      const r = base * (1.2 + 1.5 * audio.bass + beat)
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r)
      g.addColorStop(0, rgba(mix(hi, [255, 255, 255], 0.4), 0.25 + 0.25 * beat))
      g.addColorStop(1, rgba(hi, 0))
      ctx.fillStyle = g
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2)
    }
  })
  return <canvas ref={ref} style={canvasStyle} aria-hidden />
}

const tunnel: VisualizerDef = {
  id: 'tunnel',
  name: 'Tunnel',
  blurb: 'Rings rushing toward you, faster as the track gets louder.',
  Component: Tunnel,
}

export default tunnel
