import { useRef } from 'react'
import type { VisualizerDef, VisualizerProps } from '../lib/types'
import { canvasStyle, clear, lighten, mix, rgba, toRgb, useCanvasLoop } from './canvas'

const ROW_SECONDS = 0.09

/** Mirror the spectrum so bass sits in the middle columns, highs at the edges. */
function sampleRow(bands: number[], cols: number, seed: number): Float32Array {
  const row = new Float32Array(cols)
  const n = bands.length
  for (let c = 0; c < cols; c++) {
    const x = Math.abs((c / (cols - 1)) * 2 - 1) // 0 centre → 1 edge
    const pos = x * (n - 1)
    const i = Math.floor(pos)
    const frac = pos - i
    const v = (bands[i] ?? 0) * (1 - frac) + (bands[Math.min(n - 1, i + 1)] ?? 0) * frac
    // Small deterministic jitter makes it read as a lattice, not a smooth sheet.
    const jitter = 0.85 + 0.3 * Math.abs(Math.sin(c * 12.9898 + seed * 78.233))
    row[c] = v * jitter
  }
  return row
}

function Spikes(props: VisualizerProps) {
  const s = useRef<{ rows: Float32Array[]; acc: number; seed: number; cols: number }>({ rows: [], acc: 0, seed: 0, cols: 0 })
  const ref = useCanvasLoop(props, (f) => {
    const { ctx, w, h, dt, audio, palette, overlay, preview, beat } = f
    clear(f)
    const st = s.current
    const cols = preview ? 18 : 36
    const depth = preview ? 14 : 30
    if (st.cols !== cols) {
      st.rows = []
      st.cols = cols
    }
    st.acc += dt * (0.8 + 0.8 * audio.level)
    while (st.rows.length < depth) st.rows.push(sampleRow(audio.bands, cols, ++st.seed))
    let pushes = 0
    while (st.acc >= ROW_SECONDS && pushes++ < depth) {
      st.acc -= ROW_SECONDS
      // Newest row spawns at the horizon (end); the nearest row leaves the bottom.
      st.rows.push(sampleRow(audio.bands, cols, ++st.seed))
      st.rows.shift()
    }
    st.acc = Math.min(st.acc, ROW_SECONDS)
    const scroll = st.acc / ROW_SECONDS // 0..1 sub-row offset

    const hi = toRgb(palette.highlight)
    const ac = toRgb(palette.accent)
    const tip = lighten(hi, 0.35)
    const horizon = h * 0.42
    const cx = w / 2
    const camH = h * 0.62
    const amp = h * (0.55 + 0.25 * beat)

    ctx.globalCompositeOperation = overlay ? 'source-over' : 'lighter'
    // Far rows first.
    for (let r = st.rows.length - 1; r >= 0; r--) {
      const z = (r + 1 - scroll) / depth // ~0 near … 1 far
      const p = 1 / (z * 3.2 + 0.32)
      const fade = Math.min(1, (1 - z) * 1.4) * Math.min(1, z * 8 + 0.2)
      if (fade <= 0) continue
      const row = st.rows[r]
      const floorY = horizon + (camH * p) / 3.2
      const spread = w * 0.95 * p * 0.32
      const colour = mix(ac, hi, 1 - z)

      // Terrain ridge line through the spike tips.
      ctx.beginPath()
      for (let c = 0; c < cols; c++) {
        const x = cx + ((c / (cols - 1)) * 2 - 1) * spread
        const y = floorY - row[c] * amp * p * 0.32
        if (c === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      }
      ctx.strokeStyle = rgba(colour, fade * (overlay ? 0.25 : 0.35))
      ctx.lineWidth = Math.max(0.5, p * 0.6)
      ctx.stroke()

      // Vertical spikes + glowing tips.
      ctx.beginPath()
      for (let c = 0; c < cols; c++) {
        const x = cx + ((c / (cols - 1)) * 2 - 1) * spread
        const y = floorY - row[c] * amp * p * 0.32
        ctx.moveTo(x, floorY)
        ctx.lineTo(x, y)
      }
      ctx.strokeStyle = rgba(colour, fade * (overlay ? 0.3 : 0.5))
      ctx.lineWidth = Math.max(0.5, p * 0.5)
      ctx.stroke()

      if (!preview || r % 2 === 0) {
        ctx.fillStyle = rgba(tip, fade * (0.55 + 0.4 * audio.treble))
        const size = Math.max(0.8, p * 1.1)
        for (let c = 0; c < cols; c++) {
          if (row[c] < 0.12) continue
          const x = cx + ((c / (cols - 1)) * 2 - 1) * spread
          const y = floorY - row[c] * amp * p * 0.32
          ctx.fillRect(x - size / 2, y - size / 2, size, size)
        }
      }
    }

    // Horizon glow.
    if (!overlay) {
      ctx.globalCompositeOperation = 'lighter'
      const g = ctx.createLinearGradient(0, horizon - h * 0.2, 0, horizon + h * 0.08)
      g.addColorStop(0, rgba(hi, 0))
      g.addColorStop(0.7, rgba(hi, 0.06 + 0.1 * audio.bass))
      g.addColorStop(1, rgba(hi, 0))
      ctx.fillStyle = g
      ctx.fillRect(0, horizon - h * 0.2, w, h * 0.28)
    }
  })
  return <canvas ref={ref} style={canvasStyle} aria-hidden />
}

const spikes: VisualizerDef = {
  id: 'spikes',
  name: 'Spike Field',
  blurb: 'A rolling lattice of spikes that rises with each frequency band.',
  Component: Spikes,
}

export default spikes
