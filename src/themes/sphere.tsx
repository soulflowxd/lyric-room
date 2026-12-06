import { useEffect, useRef } from 'react'
import { useAudioRef } from '../lib/audio'
import { useClock } from '../lib/clock'
import type { Lyrics, Track, ThemeDef, ThemeProps } from '../lib/types'
import { canvasStyle, mix, rgba, toRgb, type RGB } from '../visualizers/canvas'

/**
 * Roll: one huge extruded word at a time, painted on an invisible transparent drum that
 * tumbles around the horizontal axis. Each sung word rolls up into the front from below,
 * the previous ones roll over the top and can be seen upside-down through the back.
 * Every word of every line sits on the drum as one continuous sequence, so it never jumps.
 */

const TOP_BAR = 56
/** Angle between neighbouring words on the drum (rad). */
const STEP = (34 * Math.PI) / 180
/** Words further than this behind the current one are not drawn. */
const BEHIND = 9
/** Unsynced lyrics: one word per this many seconds. */
const UNSYNCED_STEP = 0.55

type Token = { text: string; start: number; line: number; kind: 'word' | 'gap' | 'intro' }

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
/** Smoothstep; works with a > b for a falling edge. */
const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}
const DOTS = '• • •'

function buildTokens(lyrics: Lyrics, track: Track | null): { tokens: Token[]; intro: number } {
  const tokens: Token[] = []
  if (!lyrics.synced) {
    lyrics.lines.forEach((l, li) => {
      if (l.gap || !l.text.trim()) return
      l.text
        .split(/\s+/)
        .filter(Boolean)
        .forEach((text) => tokens.push({ text, start: 0, line: li, kind: 'word' }))
    })
    if (!tokens.length) tokens.push({ text: DOTS, start: 0, line: -1, kind: 'gap' })
    return { tokens, intro: 0 }
  }
  const title = track?.title?.split(/\s+/).filter(Boolean) ?? []
  ;(title.length ? title : [DOTS]).forEach((text) => tokens.push({ text, start: -Infinity, line: -1, kind: 'intro' }))
  const intro = tokens.length
  lyrics.lines.forEach((l, li) => {
    if (l.gap || !l.text.trim()) {
      tokens.push({ text: DOTS, start: l.start, line: li, kind: 'gap' })
      return
    }
    const ws = l.words.filter((w) => w.text.trim())
    if (ws.length) {
      ws.forEach((w) => tokens.push({ text: w.text.trim(), start: w.start, line: li, kind: 'word' }))
    } else {
      const parts = l.text.split(/\s+/).filter(Boolean)
      const dur = Math.max(1, l.end - l.start) * 0.8
      parts.forEach((text, i) => tokens.push({ text, start: l.start + (dur * i) / parts.length, line: li, kind: 'word' }))
    }
  })
  return { tokens, intro }
}

/** Index of the last token with start <= t. */
function findToken(tokens: Token[], t: number): number {
  let lo = 0
  let hi = tokens.length - 1
  let ans = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (tokens[mid].start <= t) {
      ans = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return ans
}

function RollTheme(props: ThemeProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const getTime = useClock()
  const audio = useAudioRef()
  const propsRef = useRef(props)
  propsRef.current = props

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')

    let w = 1
    let h = 1
    let dpr = 1
    const resize = () => {
      const r = canvas.getBoundingClientRect()
      dpr = Math.min(window.devicePixelRatio || 1, propsRef.current.preview ? 1 : 2)
      w = Math.max(1, r.width)
      h = Math.max(1, r.height)
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
    }
    const ro = new ResizeObserver(resize)
    ro.observe(canvas)
    resize()

    // Text widths depend on font metrics: re-measure once webfonts are in.
    const widths = new Map<string, number>()
    let disposed = false
    let lastFont = ''
    const fontsIn = () => {
      if (!disposed) widths.clear()
    }
    document.fonts?.ready.then(fontsIn)
    const measure = (text: string, font: string) => {
      const key = `${font}|${text}`
      let v = widths.get(key)
      if (v === undefined) {
        if (widths.size > 600) widths.clear()
        ctx.font = `100px ${font}`
        v = ctx.measureText(text).width / 100
        widths.set(key, v)
      }
      return v
    }

    // Token sequence (rebuilt when lyrics / track change).
    let seqLyrics: Lyrics | null = null
    let seqTitle: string | undefined
    let seq: { tokens: Token[]; intro: number } = { tokens: [], intro: 0 }

    // Roll state, in "word steps".
    let pos = NaN
    let vel = 0
    let lastBeat = 0
    let clock = 0
    let shownIdx = -1
    let prevIdx = -1
    let fadeStart = 0

    let raf = 0
    let last = performance.now()

    const tick = (nowMs: number) => {
      raf = requestAnimationFrame(tick)
      if (document.hidden) {
        last = nowMs
        return
      }
      const p = propsRef.current
      const reduced = mq.matches
      const rawDt = Math.max(0, (nowMs - last) / 1000)
      const dt = Math.min(0.05, rawDt)
      const springDt = Math.min(0.5, rawDt)
      last = nowMs
      clock += dt
      const a = audio.current
      const preview = !!p.preview
      const overlay = !!p.overlay || p.palette.bg === 'transparent'

      if (p.font !== lastFont) {
        lastFont = p.font
        widths.clear()
        document.fonts?.load(`64px ${p.font}`).then(fontsIn, () => {})
      }
      if (p.lyrics !== seqLyrics || p.track?.title !== seqTitle) {
        seqLyrics = p.lyrics
        seqTitle = p.track?.title
        seq = buildTokens(p.lyrics, p.track)
      }
      const { tokens } = seq
      const n = tokens.length
      const synced = p.lyrics.synced

      // ---- which word is current ----
      let target: number
      let pop: number
      if (synced) {
        const t = getTime()
        target = findToken(tokens, t)
        const st = tokens[target].start
        pop = Number.isFinite(st) ? Math.exp(-Math.max(0, t - st) / 220) : 0
      } else {
        target = Math.floor(clock / UNSYNCED_STEP)
        pop = Math.exp(-((clock % UNSYNCED_STEP) * 1000) / 220)
      }
      const tokAt = (k: number): Token | undefined => (synced ? tokens[k] : tokens[((k % n) + n) % n])
      const curTok = tokAt(target)
      if (target !== shownIdx) {
        prevIdx = shownIdx
        shownIdx = target
        fadeStart = clock
      }

      // ---- motion (critically damped spring toward the current word) ----
      const idle = curTok?.kind === 'gap' && !reduced ? 0.14 * Math.sin(clock * 1.1) : 0
      if (Number.isNaN(pos)) pos = target - (reduced ? 0 : 1.5)
      if (reduced) {
        pos = target
        vel = 0
      } else {
        // After a seek don't tumble through dozens of words.
        if (Math.abs(target - pos) > 6) {
          pos = target - Math.sign(target - pos) * 1.4
          vel = 0
        }
        const k = 80
        const c = 2 * Math.sqrt(k)
        if (a.beat > 0.75 && lastBeat < 0.5) vel += 1.4 * (0.5 + a.bass)
        // Sub-stepped so the roll keeps real time even when frames are slow.
        const steps = Math.ceil(springDt / (1 / 120))
        const h1 = springDt / steps
        for (let i = 0; i < steps; i++) {
          vel += ((target + idle - pos) * k - vel * c) * h1
          pos += vel * h1
        }
      }
      lastBeat = a.beat

      // ---- geometry ----
      const top = preview ? 0 : TOP_BAR
      const areaH = Math.max(1, h - top)
      const cx = w / 2
      const cy = top + areaH / 2
      const R = Math.max(10, Math.min(areaH * 0.42, w * 0.5))
      const F = R * 3.4
      const speed = Math.min(Math.abs(vel), 8)
      const camY = reduced ? R * 0.25 : R * (0.32 + 0.14 * Math.sin(clock * 0.31) + speed * 0.025)
      const camX = reduced ? 0 : R * 0.22 * Math.sin(clock * 0.23)
      const roll = reduced ? 0 : 0.035 * Math.sin(clock * 0.27)
      const phi = Math.atan2(camY, F)
      const cr = Math.cos(roll)
      const sr = Math.sin(roll)
      const px = clamp(R * 0.5 * clamp(p.scale, 0.6, 1.8), 8, 900)
      const maxW = w * (preview ? 0.9 : 0.86)
      const depth = px * 0.3

      // ---- colours ----
      const pal = p.palette
      const textC = toRgb(pal.text)
      const hl = toRgb(pal.highlight)
      const accent = toRgb(pal.accent)
      const deep = mix(accent, [0, 0, 0], 0.55)

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'
      if (overlay) ctx.clearRect(0, 0, w, h)
      else {
        ctx.fillStyle = pal.bg
        ctx.fillRect(0, 0, w, h)
        // Big soft drifting colour blobs.
        const blobs: [RGB, number, number, number, number][] = [
          [accent, 0.21, 0.17, 0.3, 0.28],
          [textC, 0.13, 0.29, 0.75, 0.62],
          [hl, 0.09, 0.11, 0.62, 0.22],
          [toRgb(pal.secondary), 0.17, 0.23, 0.25, 0.8],
        ]
        const count = preview ? 2 : blobs.length
        const big = Math.max(w, h)
        for (let i = 0; i < count; i++) {
          const [col, fx, fy, bx, by] = blobs[i]
          const x = w * (bx + 0.16 * Math.sin(clock * fx + i * 1.7))
          const y = h * (by + 0.14 * Math.cos(clock * fy + i * 2.3))
          const rad = big * (0.42 + 0.06 * Math.sin(clock * 0.2 + i))
          const g = ctx.createRadialGradient(x, y, 0, x, y, rad)
          const al = (i === 0 ? 0.26 : 0.16) * (1 + 0.25 * a.bass)
          g.addColorStop(0, rgba(col, al))
          g.addColorStop(0.5, rgba(col, al * 0.4))
          g.addColorStop(1, rgba(col, 0))
          ctx.fillStyle = g
          ctx.fillRect(0, 0, w, h)
        }
      }

      // Project a drum point (angle theta, radius r; word centred at x = 0).
      const project = (theta: number, r: number) => {
        const y = r * Math.sin(theta)
        const z = r * Math.cos(theta)
        const s = F / (F - z)
        const dx = camX * (1 - s)
        const dy = -y * s + camY * (1 - s)
        return { X: cx + dx * cr - dy * sr, Y: cy + dx * sr + dy * cr, s }
      }

      // ---- faint drum rims ----
      if (!preview) {
        const half = Math.min(w * 0.47, maxW / 2 + px * 0.4)
        ctx.lineWidth = 1
        ctx.strokeStyle = rgba(textC, overlay ? 0.1 : 0.08)
        for (const side of [-1, 1]) {
          ctx.beginPath()
          ctx.ellipse(cx + side * half + camX * 0.05, cy + camY * 0.02, R * 0.1, R * 1.02, roll, side < 0 ? Math.PI / 2 : -Math.PI / 2, side < 0 ? (Math.PI * 3) / 2 : Math.PI / 2)
          ctx.stroke()
        }
      }

      // ---- words ----
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.font = `${px}px ${p.font}`

      const drawAt = (theta: number, r: number, scale: number, fill: string, text: string) => {
        const q = project(theta, r)
        const hs = q.s * scale
        const vs = Math.cos(theta + phi) * q.s * scale
        if (Math.abs(vs) < 0.02) return
        ctx.setTransform(dpr * cr * hs, dpr * sr * hs, dpr * -sr * vs, dpr * cr * vs, dpr * q.X, dpr * q.Y)
        ctx.fillStyle = fill
        ctx.fillText(text, 0, 0)
      }

      type Item = { k: number; tok: Token; theta: number; alpha: number; c: number }
      const items: Item[] = []
      const curLine = curTok?.line ?? -1

      if (reduced) {
        const f = smooth(0, 0.3, clock - fadeStart)
        const cur = tokAt(shownIdx)
        if (cur) items.push({ k: shownIdx, tok: cur, theta: 0, alpha: f, c: 1 })
        const prv = prevIdx >= 0 || !synced ? tokAt(prevIdx) : undefined
        if (prv && f < 1) items.unshift({ k: prevIdx, tok: prv, theta: 0, alpha: 1 - f, c: 1 })
      } else {
        const behind = preview ? 5 : BEHIND
        for (let k = Math.floor(pos) - behind; k <= Math.ceil(pos) + 2; k++) {
          const tok = tokAt(k)
          if (!tok) continue
          const d = pos - k // > 0: already rolled up and over
          const theta = d * STEP
          const c = Math.cos(theta + phi)
          let alpha =
            c >= 0 ? 0.3 + 0.7 * smooth(0, 1, Math.cos(theta)) : (preview ? 0.18 : 0.3) * smooth(0, 0.45, -c)
          alpha *= smooth(-1.15, -0.15, d) // upcoming words fade in as they roll up
          alpha *= smooth(behind, behind - 2, d) // the oldest ones fade out
          if (tok.line !== curLine) alpha *= 0.6
          if (alpha > 0.01) items.push({ k, tok, theta, alpha, c })
        }
        // Far side first, then front faces from the edges toward the centre.
        items.sort((x, y) => x.c - y.c)
      }

      const layers = preview ? 4 : 11
      const blur = !preview && !reduced && Math.abs(vel) > 1.4

      for (const it of items) {
        const { tok, theta, alpha } = it
        const isCur = it.k === target
        const wScale = Math.min(1, maxW / Math.max(1, measure(tok.text, p.font) * px))
        const pulse = isCur && !reduced ? 1 + 0.06 * pop + 0.035 * a.bass + 0.02 * a.beat : 1
        const scale = wScale * pulse
        const front = it.c >= 0
        // Light falls from above-front: faces turned toward us are brightest.
        const lit = 0.55 + 0.45 * Math.max(0, Math.cos(theta - 0.25))
        let face: RGB
        if (tok.kind === 'gap') face = mix(textC, hl, 0.5 + 0.5 * Math.sin(clock * 2.4))
        else if (tok.kind === 'intro') face = hl
        else face = isCur ? mix(textC, hl, 0.45 * pop) : textC
        face = mix([0, 0, 0], face, lit)

        // Motion smear along the roll.
        if (blur && front) {
          const sm = clamp(vel, -10, 10) * STEP * 0.025
          for (let j = 3; j >= 1; j--) drawAt(theta - sm * j, R, scale, rgba(face, (alpha * 0.2) / j), tok.text)
        }

        // Extrusion: the same word at smaller radii, darker the deeper it goes. Draw far to near.
        const nl = front ? layers : Math.min(3, layers)
        for (let s = 0; s <= nl; s++) {
          const i = front ? nl - s : s
          if (i === 0) {
            drawAt(theta, R, scale, rgba(face, alpha), tok.text)
          } else {
            const col = mix(mix(accent, deep, i / nl), [0, 0, 0], 1 - lit)
            drawAt(theta, R - (depth * i) / nl, scale, rgba(col, alpha * (front ? 1 : 0.8)), tok.text)
          }
        }
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      disposed = true
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [getTime, audio])

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        background: props.overlay ? 'transparent' : props.palette.bg,
      }}
    >
      <canvas ref={canvasRef} style={canvasStyle} aria-hidden />
    </div>
  )
}

const roll: ThemeDef = {
  id: 'roll',
  name: 'Roll',
  blurb: 'One huge extruded word at a time on a tumbling drum; each new word rolls up from below.',
  font: "'Archivo Black', system-ui",
  palette: {
    bg: '#120c0e',
    text: '#ff8a78',
    highlight: '#ffd2c4',
    secondary: 'rgba(255,138,120,0.35)',
    accent: '#b8342a',
  },
  Component: RollTheme,
}

export default roll
