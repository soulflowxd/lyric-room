import type { VisualizerDef, VisualizerProps } from '../lib/types'
import { canvasStyle, clear, hueShift, mix, rgba, toRgb, useCanvasLoop, type RGB } from './canvas'

type Blob = { ax: number; ay: number; fx: number; fy: number; px: number; py: number; r: number; band: number; tone: number }

// Deterministic blob layout: lissajous drift around the centre.
const BLOBS: Blob[] = [
  { ax: 0.28, ay: 0.22, fx: 0.031, fy: 0.043, px: 0.0, py: 1.1, r: 0.55, band: 0, tone: 0 },
  { ax: 0.32, ay: 0.26, fx: 0.027, fy: 0.021, px: 2.1, py: 0.4, r: 0.48, band: 2, tone: 1 },
  { ax: 0.24, ay: 0.3, fx: 0.019, fy: 0.035, px: 4.0, py: 2.7, r: 0.42, band: 5, tone: 2 },
  { ax: 0.34, ay: 0.18, fx: 0.041, fy: 0.017, px: 1.3, py: 3.9, r: 0.36, band: 9, tone: 3 },
  { ax: 0.2, ay: 0.24, fx: 0.023, fy: 0.029, px: 5.2, py: 5.0, r: 0.3, band: 12, tone: 1 },
]

function Aura(props: VisualizerProps) {
  const ref = useCanvasLoop(props, (f) => {
    const { ctx, w, h, t, audio, palette, overlay, preview, beat } = f
    clear(f)
    const hi = toRgb(palette.highlight)
    const ac = toRgb(palette.accent)
    const tones: RGB[] = [hi, ac, hueShift(mix(hi, ac, 0.5), 40), hueShift(hi, -35)]
    const base = Math.max(w, h)
    const count = preview ? 4 : BLOBS.length

    ctx.globalCompositeOperation = overlay ? 'lighter' : 'screen'
    for (let i = 0; i < count; i++) {
      const b = BLOBS[i]
      const energy = audio.bands[b.band] ?? 0
      const cx = w * (0.5 + b.ax * Math.sin(t * b.fx * 6.28 + b.px))
      const cy = h * (0.5 + b.ay * Math.cos(t * b.fy * 6.28 + b.py))
      const r = base * b.r * (0.75 + 0.35 * audio.bass + 0.25 * energy + 0.08 * beat)
      const alpha = (overlay ? 0.22 : 0.5) * (0.45 + 0.55 * audio.level + 0.35 * energy) + 0.12 * beat
      const c = tones[b.tone]
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r)
      g.addColorStop(0, rgba(c, alpha))
      g.addColorStop(0.35, rgba(c, alpha * 0.55))
      g.addColorStop(1, rgba(c, 0))
      ctx.fillStyle = g
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2)
    }

    // Soft whole-frame flash on beats.
    if (beat > 0.05 && !overlay) {
      ctx.globalCompositeOperation = 'lighter'
      const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, base * 0.7)
      g.addColorStop(0, rgba(mix(hi, [255, 255, 255], 0.5), 0.08 * beat))
      g.addColorStop(1, rgba(hi, 0))
      ctx.fillStyle = g
      ctx.fillRect(0, 0, w, h)
    }

    // Vignette keeps lyrics legible on top.
    if (!overlay) {
      ctx.globalCompositeOperation = 'source-over'
      const v = ctx.createRadialGradient(w / 2, h / 2, base * 0.2, w / 2, h / 2, base * 0.75)
      v.addColorStop(0, 'rgba(0,0,0,0)')
      v.addColorStop(1, 'rgba(0,0,0,0.45)')
      ctx.fillStyle = v
      ctx.fillRect(0, 0, w, h)
    }
  })
  return <canvas ref={ref} style={canvasStyle} aria-hidden />
}

const aura: VisualizerDef = {
  id: 'aura',
  name: 'Aura',
  blurb: 'Soft glowing colour clouds that breathe with the bass.',
  Component: Aura,
}

export default aura
