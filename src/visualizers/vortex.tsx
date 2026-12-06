import { useRef } from 'react'
import type { VisualizerDef, VisualizerProps } from '../lib/types'
import { canvasStyle, clear, lighten, mix, rgba, toRgb, useCanvasLoop } from './canvas'

type Field = { n: number; r: Float32Array; a: Float32Array; v: Float32Array; tone: Uint8Array }

function makeField(n: number): Field {
  const f: Field = { n, r: new Float32Array(n), a: new Float32Array(n), v: new Float32Array(n), tone: new Uint8Array(n) }
  for (let i = 0; i < n; i++) spawn(f, i, Math.random())
  return f
}

function spawn(f: Field, i: number, r: number) {
  f.r[i] = r
  // Two spiral arms with scatter.
  f.a[i] = (i % 2) * Math.PI + r * 5 + (Math.random() - 0.5) * 0.9
  f.v[i] = 0.6 + Math.random() * 0.8
  f.tone[i] = Math.random() < 0.65 ? 0 : 1
}

const BUCKETS = 3

function Vortex(props: VisualizerProps) {
  const s = useRef<{ field: Field | null; spin: number; arcs: { seed: number; life: number }[]; lastBeat: number }>({
    field: null,
    spin: 0,
    arcs: [],
    lastBeat: 0,
  })
  const ref = useCanvasLoop(props, (fr) => {
    const { ctx, w, h, dt, audio, palette, overlay, preview, beat } = fr
    clear(fr)
    const st = s.current
    const count = preview ? 300 : overlay ? 1200 : 2400
    if (!st.field || st.field.n !== count) st.field = makeField(count)
    const field = st.field

    const hi = toRgb(palette.highlight)
    const ac = toRgb(palette.accent)
    const colours = [lighten(hi, 0.15), ac]
    const cx = w / 2
    const cy = h / 2
    const R = Math.hypot(w, h) * 0.5 * (1 + 0.12 * audio.bass + 0.05 * beat)
    const spinRate = 0.35 + 2.2 * audio.mid + 0.6 * audio.level
    st.spin += dt * 0.15

    // Paths bucketed by colour × radius band so we stroke 6 times per frame, not per particle.
    const paths: Path2D[] = Array.from({ length: 2 * BUCKETS }, () => new Path2D())
    for (let i = 0; i < field.n; i++) {
      const r = field.r[i]
      const omega = (spinRate * field.v[i]) / (r + 0.12)
      const a0 = field.a[i]
      field.a[i] += omega * dt
      field.r[i] -= dt * (0.02 + 0.06 * audio.level) * field.v[i]
      if (field.r[i] < 0.03) {
        spawn(field, i, 0.85 + Math.random() * 0.15)
        continue
      }
      const twist = r * 2.6 + st.spin
      const rr = r * R
      const x0 = cx + Math.cos(a0 + twist) * rr
      const y0 = cy + Math.sin(a0 + twist) * rr * 0.62
      const x1 = cx + Math.cos(field.a[i] + twist) * rr
      const y1 = cy + Math.sin(field.a[i] + twist) * rr * 0.62
      const bucket = Math.max(0, Math.min(BUCKETS - 1, Math.floor((1 - r) * BUCKETS)))
      const p = paths[field.tone[i] * BUCKETS + bucket]
      // Radius can go non-finite after a long stall (huge dt); respawn instead of crashing.
      if (!p || !Number.isFinite(x0 + y0 + x1 + y1)) {
        spawn(field, i, 0.85 + Math.random() * 0.15)
        continue
      }
      p.moveTo(x0, y0)
      p.lineTo(x1, y1)
    }

    ctx.globalCompositeOperation = overlay ? 'source-over' : 'lighter'
    ctx.lineCap = 'round'
    for (let tone = 0; tone < 2; tone++) {
      for (let b = 0; b < BUCKETS; b++) {
        // Inner particles brighter.
        const alpha = (overlay ? 0.35 : 0.5) * (0.35 + 0.3 * b) * (0.6 + 0.6 * audio.level)
        ctx.strokeStyle = rgba(colours[tone], alpha)
        ctx.lineWidth = preview ? 0.8 : 1 + 0.4 * b
        ctx.stroke(paths[tone * BUCKETS + b])
      }
    }

    // Electric arcs on strong beats.
    if (beat > 0.85 && performance.now() - st.lastBeat > 180) {
      st.lastBeat = performance.now()
      const k = preview ? 1 : 2 + Math.floor(Math.random() * 2)
      for (let i = 0; i < k; i++) st.arcs.push({ seed: Math.random() * 1000, life: 1 })
    }
    if (st.arcs.length) {
      ctx.globalCompositeOperation = 'lighter'
      const arcColour = mix(hi, [255, 255, 255], 0.6)
      for (const arc of st.arcs) {
        let seed = arc.seed
        const rnd = () => {
          seed = (seed * 9301 + 49297) % 233280
          return seed / 233280
        }
        const angle = rnd() * Math.PI * 2
        const len = R * (0.35 + rnd() * 0.4)
        ctx.beginPath()
        let x = cx
        let y = cy
        ctx.moveTo(x, y)
        const steps = 9
        for (let sIdx = 1; sIdx <= steps; sIdx++) {
          const d = (len * sIdx) / steps
          const jit = (rnd() - 0.5) * len * 0.16
          x = cx + Math.cos(angle) * d + Math.cos(angle + Math.PI / 2) * jit
          y = cy + (Math.sin(angle) * d + Math.sin(angle + Math.PI / 2) * jit) * 0.62
          ctx.lineTo(x, y)
        }
        ctx.strokeStyle = rgba(arcColour, 0.7 * arc.life)
        ctx.lineWidth = preview ? 1 : 2
        ctx.stroke()
        ctx.strokeStyle = rgba(hi, 0.25 * arc.life)
        ctx.lineWidth = preview ? 3 : 7
        ctx.stroke()
        arc.life -= dt * 4
      }
      st.arcs = st.arcs.filter((a) => a.life > 0)
    }

    // Eye of the storm.
    if (!overlay) {
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 0.18)
      g.addColorStop(0, rgba(lighten(hi, 0.5), 0.3 + 0.3 * beat))
      g.addColorStop(1, rgba(hi, 0))
      ctx.fillStyle = g
      ctx.fillRect(cx - R * 0.18, cy - R * 0.18, R * 0.36, R * 0.36)
    }
  })
  return <canvas ref={ref} style={canvasStyle} aria-hidden />
}

const vortex: VisualizerDef = {
  id: 'vortex',
  name: 'Storm',
  blurb: 'A swirling storm of particles with lightning on the beat.',
  Component: Vortex,
}

export default vortex
