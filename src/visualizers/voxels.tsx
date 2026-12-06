import { useRef } from 'react'
import type { VisualizerDef, VisualizerProps } from '../lib/types'
import { canvasStyle, clear, hueShift, isLight, lighten, mix, rgba, toRgb, useCanvasLoop, type RGB } from './canvas'

const shade = (c: RGB, k: number): RGB => [c[0] * k, c[1] * k, c[2] * k]

function Voxels(props: VisualizerProps) {
  const s = useRef<{ heights: Float32Array; n: number }>({ heights: new Float32Array(0), n: 0 })
  const ref = useCanvasLoop(props, (f) => {
    const { ctx, w, h, t, dt, audio, palette, overlay, preview, beat } = f
    clear(f)
    const n = preview ? 6 : 9
    const st = s.current
    if (st.n !== n) {
      st.heights = new Float32Array(n * n)
      st.n = n
    }

    const bgLight = !overlay && palette.bg !== 'transparent' && isLight(toRgb(palette.bg))
    const pastelA = lighten(toRgb(palette.highlight), 0.45)
    const pastelB = lighten(toRgb(palette.accent), 0.45)

    // Fit the isometric diamond in the frame.
    const TALL = 2.4 // tallest column, in tile widths
    const tileW = Math.min((w * 0.82) / n, (h * 0.86) / (n / 2 + TALL))
    const tileH = tileW / 2
    const maxH = tileW * TALL
    const ox = w / 2
    const oy = (h - (n * tileH + maxH)) / 2 + maxH

    ctx.globalAlpha = overlay ? 0.75 : 1
    // Back-to-front: increasing i + j.
    for (let sum = 0; sum <= (n - 1) * 2; sum++) {
      for (let i = Math.max(0, sum - (n - 1)); i <= Math.min(n - 1, sum); i++) {
        const j = sum - i
        const k = i * n + j
        // Distance from the centre picks the band: bass in the middle.
        const d = Math.hypot(i - (n - 1) / 2, j - (n - 1) / 2) / ((n - 1) * 0.7071)
        const band = audio.bands[Math.min(audio.bands.length - 1, Math.floor(d * (audio.bands.length - 1)))] ?? 0
        const bob = 0.06 * Math.sin(t * 1.3 + i * 0.6 + j * 0.45)
        const target = 0.12 + band * 0.85 + bob + 0.1 * beat * (1 - d)
        // Springy smoothing toward the target height.
        st.heights[k] += (target - st.heights[k]) * Math.min(1, dt * 9)
        const hh = Math.max(0.05, st.heights[k]) * maxH

        const x = ox + (i - j) * (tileW / 2)
        const y = oy + (i + j) * (tileH / 2)
        const base = hueShift(mix(pastelA, pastelB, (i + j) / ((n - 1) * 2)), Math.sin(t * 0.15 + d * 2) * 18)
        const top = lighten(base, 0.15 + 0.2 * band)
        const left = shade(base, bgLight ? 0.86 : 0.72)
        const right = shade(base, bgLight ? 0.74 : 0.55)
        const gap = tileW * 0.06 // tiny gutter so blocks read as separate, soft-edged units
        const hw = tileW / 2 - gap
        const hh2 = tileH / 2 - gap / 2

        // Left face
        ctx.beginPath()
        ctx.moveTo(x - hw, y)
        ctx.lineTo(x, y + hh2)
        ctx.lineTo(x, y + hh2 - hh)
        ctx.lineTo(x - hw, y - hh)
        ctx.closePath()
        ctx.fillStyle = rgba(left, 1)
        ctx.fill()
        // Right face
        ctx.beginPath()
        ctx.moveTo(x + hw, y)
        ctx.lineTo(x, y + hh2)
        ctx.lineTo(x, y + hh2 - hh)
        ctx.lineTo(x + hw, y - hh)
        ctx.closePath()
        ctx.fillStyle = rgba(right, 1)
        ctx.fill()
        // Top face
        ctx.beginPath()
        ctx.moveTo(x, y - hh - hh2)
        ctx.lineTo(x + hw, y - hh)
        ctx.lineTo(x, y - hh + hh2)
        ctx.lineTo(x - hw, y - hh)
        ctx.closePath()
        ctx.fillStyle = rgba(top, 1)
        ctx.fill()
        // Soft highlight edge on the top face.
        ctx.strokeStyle = rgba([255, 255, 255], bgLight ? 0.5 : 0.25)
        ctx.lineWidth = Math.max(0.5, tileW * 0.012)
        ctx.stroke()
      }
    }
    ctx.globalAlpha = 1
  })
  return <canvas ref={ref} style={canvasStyle} aria-hidden />
}

const voxels: VisualizerDef = {
  id: 'voxels',
  name: 'Blocks',
  blurb: 'A little pastel city of blocks that bounces with the music.',
  Component: Voxels,
}

export default voxels
