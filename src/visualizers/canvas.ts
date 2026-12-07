import { useEffect, useRef } from 'react'
import { useAudioRef, type AudioFrame } from '../lib/audio'
import { getVizSpeed } from '../lib/speed'
import type { Palette, VisualizerProps } from '../lib/types'

export type RGB = [number, number, number]

const rgbCache = new Map<string, RGB>()
let probe: CanvasRenderingContext2D | null = null

/** Parse any CSS colour (hex, rgb(a), hsl) to RGB via the browser. Cached. */
export function toRgb(color: string): RGB {
  const hit = rgbCache.get(color)
  if (hit) return hit
  if (!probe) {
    const c = document.createElement('canvas')
    c.width = c.height = 1
    probe = c.getContext('2d', { willReadFrequently: true })
  }
  let out: RGB = [255, 255, 255]
  if (probe) {
    probe.clearRect(0, 0, 1, 1)
    probe.fillStyle = '#fff'
    probe.fillStyle = color
    probe.fillRect(0, 0, 1, 1)
    const d = probe.getImageData(0, 0, 1, 1).data
    out = [d[0], d[1], d[2]]
  }
  if (rgbCache.size > 256) rgbCache.clear()
  rgbCache.set(color, out)
  return out
}

export const rgba = (c: RGB, a: number) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${Math.max(0, Math.min(1, a))})`

export const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]

/** Lighten toward white (t 0..1). */
export const lighten = (c: RGB, t: number): RGB => mix(c, [255, 255, 255], t)

/** Rotate hue of an RGB colour by `deg`. */
export function hueShift([r, g, b]: RGB, deg: number): RGB {
  const a = (deg * Math.PI) / 180
  const cos = Math.cos(a)
  const sin = Math.sin(a)
  const m = [
    0.213 + cos * 0.787 - sin * 0.213, 0.715 - cos * 0.715 - sin * 0.715, 0.072 - cos * 0.072 + sin * 0.928,
    0.213 - cos * 0.213 + sin * 0.143, 0.715 + cos * 0.285 + sin * 0.14, 0.072 - cos * 0.072 - sin * 0.283,
    0.213 - cos * 0.213 - sin * 0.787, 0.715 - cos * 0.715 + sin * 0.715, 0.072 + cos * 0.928 + sin * 0.072,
  ]
  const cl = (v: number) => Math.max(0, Math.min(255, v))
  return [cl(r * m[0] + g * m[1] + b * m[2]), cl(r * m[3] + g * m[4] + b * m[5]), cl(r * m[6] + g * m[7] + b * m[8])]
}

/** Is a palette bg light? (used to pick blend modes) */
export const isLight = (c: RGB) => (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255 > 0.55

export type FrameInfo = {
  ctx: CanvasRenderingContext2D
  /** CSS pixel size. The context is already scaled by DPR. */
  w: number
  h: number
  /** Effective seconds since start, already slowed for reduced motion. */
  t: number
  /** Effective delta seconds (clamped). */
  dt: number
  audio: AudioFrame
  palette: Palette
  preview: boolean
  overlay: boolean
  reduced: boolean
  /** Beat value with reduced-motion applied (0 when reduced). */
  beat: number
}

/** Clear the frame with palette.bg (or transparent in overlay). */
export function clear(f: FrameInfo) {
  const { ctx, w, h, palette, overlay } = f
  if (overlay || palette.bg === 'transparent') {
    ctx.clearRect(0, 0, w, h)
  } else {
    ctx.fillStyle = palette.bg
    ctx.fillRect(0, 0, w, h)
  }
}

/**
 * Shared canvas + rAF loop: DPR-aware resize, pause while hidden,
 * reduced-motion slowdown, live props via ref.
 */
export function useCanvasLoop(props: VisualizerProps, draw: (f: FrameInfo) => void, onResize?: (w: number, h: number) => void) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const audio = useAudioRef()
  const propsRef = useRef(props)
  propsRef.current = props
  const drawRef = useRef(draw)
  drawRef.current = draw
  const resizeRef = useRef(onResize)
  resizeRef.current = onResize

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    let w = 0
    let h = 0
    let dpr = 1

    const resize = () => {
      const r = canvas.getBoundingClientRect()
      dpr = Math.min(window.devicePixelRatio || 1, propsRef.current.preview ? 1 : 2)
      w = Math.max(1, r.width)
      h = Math.max(1, r.height)
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      resizeRef.current?.(w, h)
    }
    const ro = new ResizeObserver(resize)
    ro.observe(canvas)
    resize()

    let raf = 0
    let last = performance.now()
    let t = 0
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick)
      if (document.hidden) {
        last = now
        return
      }
      const reduced = mq.matches
      const rawDt = Math.min(0.1, (now - last) / 1000)
      last = now
      // "Visualizer speed" slows (or quickens) every visualizer; reduced motion slows it further.
      const speed = getVizSpeed()
      const dt = rawDt * (reduced ? 0.25 : 1) * speed
      t += dt
      const p = propsRef.current
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.globalCompositeOperation = 'source-over'
      ctx.globalAlpha = 1
      const a = audio.current
      drawRef.current({
        ctx,
        w,
        h,
        t,
        dt,
        audio: a,
        palette: p.palette,
        preview: !!p.preview,
        overlay: !!p.overlay || p.palette.bg === 'transparent',
        reduced,
        // Slowed down also means calmer: beat flashes shrink with the speed.
        beat: reduced ? 0 : a.beat * Math.min(1, speed),
      })
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [audio])

  return canvasRef
}

export const canvasStyle: React.CSSProperties = {
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  display: 'block',
}
