import { AnimatePresence, motion, useReducedMotion } from '../lib/motion'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { PopEmoji } from '../components/PopEmoji'
import { useLyricCursor } from '../lib/clock'
import { EMOJI_FONT, lineEmoji } from '../lib/emoji'
import type { Line, Palette, ThemeDef, ThemeProps } from '../lib/types'
import { canvasStyle, rgba, useCanvasLoop, type FrameInfo, type RGB } from '../visualizers/canvas'

// ---------- helpers ----------

/** Deterministic PRNG so stars, nebula and word layouts never jump between renders. */
function rng(seed: number) {
  let s = (Math.abs(Math.floor(seed)) * 2654435761) % 2147483647 || 1
  return () => {
    s = (s * 16807) % 2147483647
    return (s - 1) / 2147483646
  }
}

const frac = (v: number) => v - Math.floor(v)
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))

const TRAIL_GREEN: RGB = [166, 255, 77] // #a6ff4d
const TRAIL_PINK: RGB = [255, 79, 216] // #ff4fd8
const JET_CYAN: RGB = [90, 209, 255]
const JET_PINK: RGB = [255, 140, 226]

const TOP_BAR = 56

// ---------- canvas: space, stars, nebula, jets ----------

type Star = { x: number; y: number; r: number; a: number; depth: number; tw: number; ph: number }
type Blob = { x: number; y: number; r: number; c: RGB; a: number; sp: number; ph: number }

type Jet = {
  s: number
  lane: number
  weaveAmp: number
  weaveFreq: number
  phase: number
  loopAt: number
  loopLen: number
  loopR: number
  pass: number
  trail: RGB
  body: RGB
  seed: number
}

const TRAIL_LEN = 0.75
const LOOP_SPAN = 0.22

function newPass(j: Jet, first = false) {
  const r = rng(j.seed * 977 + j.pass * 131 + 7)
  j.lane = (r() - 0.5) * 0.36
  j.weaveAmp = 0.015 + r() * 0.03
  j.weaveFreq = 1.2 + r() * 1.6
  j.phase = r() * Math.PI * 2
  const loops = r() < 0.4
  j.loopAt = loops ? 0.35 + r() * 0.3 : 99
  j.loopLen = loops ? LOOP_SPAN : 0
  j.loopR = 0.05 + r() * 0.04
  if (!first) j.s = -0.05
}

function makeJet(seed: number, trail: RGB, body: RGB, s: number): Jet {
  const j: Jet = { s, lane: 0, weaveAmp: 0, weaveFreq: 0, phase: 0, loopAt: 99, loopLen: 0, loopR: 0, pass: 0, trail, body, seed }
  newPass(j, true)
  return j
}

/** Position of a jet at path parameter s (0 = bottom-left off-screen, 1 = top-right off-screen). */
function jetPos(j: Jet, s: number, w: number, h: number, t: number): [number, number] {
  const x0 = -0.08 * w
  const y0 = 1.06 * h
  const x1 = 1.08 * w
  const y1 = -0.06 * h
  const dx = x1 - x0
  const dy = y1 - y0
  const len = Math.hypot(dx, dy)
  const ux = dx / len
  const uy = dy / len
  const px = -uy
  const py = ux
  const diag = len

  // Loop window: forward progress pauses while the jet traces a circle, so the path stays continuous.
  let se = s
  let ox = 0
  let oy = 0
  if (s > j.loopAt) {
    if (s < j.loopAt + j.loopLen) {
      const a = ((s - j.loopAt) / j.loopLen) * Math.PI * 2
      const R = j.loopR * diag
      const f = Math.sin(a) * R
      const p = (1 - Math.cos(a)) * R
      ox = ux * f + px * p
      oy = uy * f + py * p
      se = j.loopAt
    } else se = s - j.loopLen
  }
  // Gentle curve (bowed path) + sinusoidal weave.
  const bow = Math.sin(se * Math.PI) * 0.08
  const weave = Math.sin(se * j.weaveFreq * Math.PI * 2 + j.phase + t * 0.5) * j.weaveAmp
  const off = (j.lane + bow + weave) * diag * 0.5
  return [x0 + dx * se + px * off + ox, y0 + dy * se + py * off + oy]
}

function drawTrail(ctx: CanvasRenderingContext2D, j: Jet, f: FrameInfo, glow: number) {
  const { w, h, t, preview } = f
  const N = preview ? 28 : 64
  const pts: [number, number][] = []
  const s0 = j.s - TRAIL_LEN - j.loopLen
  for (let i = 0; i <= N; i++) pts.push(jetPos(j, s0 + ((j.s - s0) * i) / N, w, h, t))
  const base = Math.max(1, Math.min(w, h) * 0.004)
  const passes: [number, number, RGB][] = [
    [base * 7, 0.06 * glow, j.trail],
    [base * 3.2, 0.16 * glow, j.trail],
    [base * 1.4, 0.75, j.trail],
    [base * 0.5, 0.7, [255, 255, 255]],
  ]
  ctx.lineCap = 'butt'
  for (const [lw, a, c] of passes) {
    ctx.lineWidth = lw
    for (let i = 1; i <= N; i++) {
      const k = i / N
      const fade = k * k
      ctx.strokeStyle = rgba(c, a * fade)
      ctx.beginPath()
      ctx.moveTo(pts[i - 1][0], pts[i - 1][1])
      ctx.lineTo(pts[i][0], pts[i][1])
      ctx.stroke()
    }
  }
}

function drawJet(ctx: CanvasRenderingContext2D, j: Jet, f: FrameInfo, glow: number) {
  const { w, h, t } = f
  const [x, y] = jetPos(j, j.s, w, h, t)
  const [bx, by] = jetPos(j, j.s - 0.004, w, h, t)
  const ang = Math.atan2(y - by, x - bx)
  const sz = Math.max(5, Math.min(w, h) * 0.022)
  // Engine glow.
  const g = ctx.createRadialGradient(x, y, 0, x, y, sz * 2.6)
  g.addColorStop(0, rgba(j.trail, 0.55 * glow))
  g.addColorStop(1, rgba(j.trail, 0))
  ctx.fillStyle = g
  ctx.beginPath()
  ctx.arc(x, y, sz * 2.6, 0, Math.PI * 2)
  ctx.fill()
  // Ship glyph.
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(ang)
  ctx.fillStyle = rgba(j.body, 1)
  ctx.beginPath()
  ctx.moveTo(sz, 0)
  ctx.lineTo(-sz * 0.7, sz * 0.62)
  ctx.lineTo(-sz * 0.35, 0)
  ctx.lineTo(-sz * 0.7, -sz * 0.62)
  ctx.closePath()
  ctx.fill()
  ctx.fillStyle = 'rgba(255,255,255,0.85)'
  ctx.beginPath()
  ctx.ellipse(sz * 0.25, 0, sz * 0.22, sz * 0.12, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

function SpaceCanvas({ palette, preview, overlay }: { palette: Palette; preview?: boolean; overlay?: boolean }) {
  const stars = useMemo<Star[]>(() => {
    const r = rng(2024)
    return Array.from({ length: preview ? 50 : 280 }, () => ({
      x: r(),
      y: r(),
      r: 0.35 + r() ** 3 * 1.4,
      a: 0.25 + r() * 0.65,
      depth: 0.3 + r() * 1.2,
      tw: 0.6 + r() * 2.5,
      ph: r() * Math.PI * 2,
    }))
  }, [preview])

  const blobs = useMemo<Blob[]>(() => {
    const r = rng(77)
    const cols: RGB[] = [
      [124, 58, 237],
      [91, 33, 182],
      [168, 85, 247],
      [192, 38, 211],
      [67, 56, 202],
      [139, 92, 246],
    ]
    return Array.from({ length: preview ? 4 : 7 }, (_, i) => ({
      x: 0.1 + r() * 0.8,
      y: 0.1 + r() * 0.8,
      r: 0.25 + r() * 0.3,
      c: cols[i % cols.length],
      a: 0.16 + r() * 0.16,
      sp: 0.02 + r() * 0.04,
      ph: r() * Math.PI * 2,
    }))
  }, [preview])

  const jets = useRef<Jet[] | null>(null)
  if (!jets.current) jets.current = [makeJet(1, TRAIL_GREEN, JET_CYAN, 0.7), makeJet(2, TRAIL_PINK, JET_PINK, 0.35)]

  const draw = useCallback(
    (f: FrameInfo) => {
      const { ctx, w, h, t, dt, audio, overlay: ov, reduced } = f
      if (ov) ctx.clearRect(0, 0, w, h)
      else {
        ctx.fillStyle = f.palette.bg
        ctx.fillRect(0, 0, w, h)
        // Nebula clouds.
        ctx.globalCompositeOperation = 'lighter'
        const m = Math.max(w, h)
        for (const b of blobs) {
          const bx = (b.x + Math.sin(t * b.sp + b.ph) * 0.05) * w
          const by = (b.y + Math.cos(t * b.sp * 0.8 + b.ph) * 0.05) * h
          const R = b.r * m
          const g = ctx.createRadialGradient(bx, by, 0, bx, by, R)
          g.addColorStop(0, rgba(b.c, b.a))
          g.addColorStop(0.5, rgba(b.c, b.a * 0.4))
          g.addColorStop(1, rgba(b.c, 0))
          ctx.fillStyle = g
          ctx.fillRect(bx - R, by - R, R * 2, R * 2)
        }
        // Stars with slow parallax drift (down-left, as if flying up-right with the jets).
        const tt = reduced ? 0 : t
        for (const s of stars) {
          const x = frac(s.x - tt * 0.006 * s.depth) * w
          const y = frac(s.y + tt * 0.004 * s.depth) * h
          const tw = reduced ? 1 : 0.65 + 0.35 * Math.sin(t * s.tw + s.ph)
          const a = clamp(s.a * tw + audio.level * 0.25 * (s.tw > 2 ? 1 : 0.3), 0, 1)
          ctx.fillStyle = `rgba(255,255,255,${a})`
          ctx.beginPath()
          ctx.arc(x, y, s.r, 0, Math.PI * 2)
          ctx.fill()
        }
      }

      // Jets.
      ctx.globalCompositeOperation = 'lighter'
      const js = jets.current!
      const glow = 1 + f.beat * 0.9 + audio.bass * 0.3
      if (reduced) {
        js[0].s = 0.78
        js[1].s = 0.6
      } else {
        const speed = 0.13 * (1 + f.beat * 1.4 + audio.bass * 0.4)
        for (const j of js) {
          j.s += dt * speed
          if (j.s > 1.05 + TRAIL_LEN + j.loopLen) {
            j.pass++
            newPass(j)
          }
        }
      }
      for (const j of js) drawTrail(ctx, j, f, glow)
      ctx.globalCompositeOperation = 'source-over'
      for (const j of js) drawJet(ctx, j, f, glow)
    },
    [blobs, stars],
  )

  const ref = useCanvasLoop({ palette, preview, overlay }, draw)
  return <canvas ref={ref} style={canvasStyle} aria-hidden />
}

// ---------- words ----------

function useSize() {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, size] as const
}

const textGlow = (c: string, overlay?: boolean) =>
  (overlay ? '0 2px 10px rgba(0,0,0,0.85), ' : '') +
  `0 0 0.3em color-mix(in srgb, ${c} 55%, transparent), 0 0 0.9em color-mix(in srgb, ${c} 30%, transparent)`

type StackProps = {
  line: Line
  lineIndex: number
  wordIndex: number
  w: number
  h: number
  palette: Palette
  font: string
  scale: number
  preview?: boolean
  overlay?: boolean
  reduce: boolean
}

/** One line as a loose staggered vertical stack of words, shrunk to fit ~88% of the width. */
function WordStack({ line, lineIndex, wordIndex, w, h, palette, font, scale, preview, overlay, reduce }: StackProps) {
  const words = line.words
  const layout = useMemo(() => {
    const n = words.length
    const maxRows = preview ? 4 : n > 14 ? 7 : 6
    const rows = Math.max(1, Math.min(n, maxRows))
    const r = rng(lineIndex * 53 + 17)
    const groups = Array.from({ length: rows }, (_, i) => {
      const a = Math.floor((i * n) / rows)
      const b = Math.floor(((i + 1) * n) / rows)
      return Array.from({ length: b - a }, (_, k) => a + k)
    })
    return groups.map((idx) => {
      const short = idx.length === 1 && words[idx[0]].text.length <= 6
      return { idx, mult: 0.82 + r() * 0.3 + (short ? r() * 0.3 : 0), off: r() * 2 - 1 }
    })
  }, [words, lineIndex, preview])
  const emoji = useMemo(() => lineEmoji(words, 2), [words])

  const availW = w * 0.88
  const availH = h * 0.82
  const fs0 = Math.max(6, Math.min(w, h) * 0.11 * scale)

  const stackRef = useRef<HTMLDivElement>(null)
  const rowRefs = useRef<(HTMLDivElement | null)[]>([])
  const [fit, setFit] = useState<{ k: number; offs: number[] }>({ k: 1, offs: [] })
  const fitRef = useRef(fit)
  fitRef.current = fit

  const measure = useCallback(() => {
    const el = stackRef.current
    if (!el) return
    const cur = fitRef.current.k
    const widths = rowRefs.current.slice(0, layout.length).map((r) => r?.offsetWidth ?? 0)
    const maxW = Math.max(1, ...widths)
    const H = Math.max(1, el.offsetHeight)
    const k = Math.min(1, cur * Math.min(availW / maxW, availH / H))
    const ratio = k / cur
    const offs = layout.map((row, i) => row.off * Math.max(0, (availW - widths[i] * ratio) / 2) * 0.7)
    setFit({ k, offs })
  }, [layout, availW, availH])

  useLayoutEffect(measure, [measure, fs0, font])
  useEffect(() => {
    let live = true
    document.fonts?.ready.then(() => live && measure())
    return () => {
      live = false
    }
  }, [measure])

  const fs = fs0 * fit.k
  const unsung = preview ? 0.35 : 0
  const accent = palette.accent

  return (
    <div
      ref={stackRef}
      style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: fs * 0.04, fontFamily: font }}
    >
      {layout.map((row, ri) => (
        <div
          key={ri}
          ref={(el) => {
            rowRefs.current[ri] = el
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.24em',
            width: 'max-content',
            whiteSpace: 'nowrap',
            fontSize: fs * row.mult,
            lineHeight: 1.12,
            fontWeight: 800,
            letterSpacing: '-0.01em',
            transform: `translateX(${fit.offs[ri] ?? 0}px)`,
          }}
        >
          {row.idx.map((i) => {
            const sung = i <= wordIndex
            const active = i === wordIndex
            const em = emoji.get(i)
            const emNode = em ? (
              sung ? (
                <PopEmoji char={em.char} animate={!preview} size="0.7em" />
              ) : (
                <span aria-hidden style={{ visibility: 'hidden', fontFamily: EMOJI_FONT, fontSize: '0.7em', lineHeight: 1 }}>
                  {em.char}
                </span>
              )
            ) : null
            return (
              <span key={i} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.12em' }}>
                {em?.before && emNode}
                <motion.span
                  initial={false}
                  animate={{
                    opacity: sung ? 1 : unsung,
                    scale: sung || reduce ? 1 : 0.97,
                    backgroundColor: active
                      ? `color-mix(in srgb, ${accent} 88%, transparent)`
                      : `color-mix(in srgb, ${accent} 0%, transparent)`,
                  }}
                  transition={
                    reduce
                      ? { duration: 0.15 }
                      : { opacity: { duration: 0.12 }, scale: { type: 'spring', stiffness: 420, damping: 24 }, backgroundColor: { duration: 0.12 } }
                  }
                  style={{
                    display: 'inline-block',
                    padding: '0.02em 0.18em 0.06em',
                    borderRadius: '0.2em',
                    color: active ? palette.highlight : palette.text,
                    textShadow: active ? (overlay ? '0 1px 4px rgba(0,0,0,0.5)' : 'none') : textGlow(palette.text, overlay),
                    boxShadow: active ? `0 0 0.5em color-mix(in srgb, ${accent} 55%, transparent)` : 'none',
                  }}
                >
                  {words[i].text}
                </motion.span>
                {em && !em.before && emNode}
              </span>
            )
          })}
        </div>
      ))}
    </div>
  )
}

// ---------- theme ----------

function Jets({ lyrics, track, palette, font, scale, preview, overlay }: ThemeProps) {
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const reduce = !!useReducedMotion()
  const [ref, { w, h }] = useSize()
  const line = lyrics.lines[lineIndex]
  const ov = overlay || palette.bg === 'transparent'
  const unit = Math.min(w, h)
  const fade = { duration: reduce ? 0.3 : 0.6 }

  const title = track?.title ?? ''
  const titleFs = Math.max(8, Math.min(unit * 0.1, (w * 0.88) / Math.max(4, title.length * 0.6)) * scale)

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        background: ov ? 'transparent' : palette.bg,
        color: palette.text,
        fontFamily: font,
        containerType: 'size',
      }}
    >
      <SpaceCanvas palette={palette} preview={preview} overlay={ov} />
      <div ref={ref} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, top: preview ? 0 : TOP_BAR }}>
        {!lyrics.synced ? (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              overflowY: 'auto',
              padding: '6cqh 6cqw',
              textAlign: 'center',
              fontWeight: 800,
              fontSize: `${3.2 * scale}cqmin`,
              lineHeight: 1.45,
              overflowWrap: 'anywhere',
              textShadow: textGlow(palette.text, ov),
            }}
          >
            {lyrics.lines.map((l, i) => (
              <div key={i} style={{ opacity: l.text ? 1 : 0.4 }}>
                {l.text || '• • •'}
              </div>
            ))}
          </div>
        ) : w > 0 ? (
          <AnimatePresence>
            {lineIndex < 0 ? (
              <motion.div
                key="intro"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={reduce ? { opacity: 0 } : { opacity: 0, y: -h * 0.25, scale: 0.92 }}
                transition={fade}
                style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', textAlign: 'center' }}
              >
                <div style={{ maxWidth: w * 0.88 }}>
                  <div
                    style={{
                      fontSize: titleFs,
                      fontWeight: 800,
                      lineHeight: 1.05,
                      color: palette.text,
                      overflowWrap: 'anywhere',
                      textShadow: textGlow(palette.text, ov),
                    }}
                  >
                    {title}
                  </div>
                  <div style={{ fontSize: Math.max(6, unit * 0.04 * scale), color: palette.secondary, paddingTop: 8, fontWeight: 600 }}>
                    {track?.artist ?? ''}
                  </div>
                </div>
              </motion.div>
            ) : line?.gap ? (
              <motion.div
                key={`gap-${lineIndex}`}
                initial={{ opacity: 0 }}
                animate={{ opacity: reduce ? 0.5 : [0.25, 0.6, 0.25] }}
                exit={{ opacity: 0 }}
                transition={reduce ? fade : { duration: 3, repeat: Infinity, ease: 'easeInOut' }}
                style={{
                  position: 'absolute',
                  inset: 0,
                  display: 'grid',
                  placeItems: 'center',
                  fontSize: Math.max(8, unit * 0.06 * scale),
                  color: palette.secondary,
                  letterSpacing: '0.2em',
                }}
              >
                • • •
              </motion.div>
            ) : line ? (
              <motion.div
                key={`line-${lineIndex}`}
                initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.97 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={reduce ? { opacity: 0 } : { opacity: 0, y: -h * 0.3, scale: 0.88, filter: 'blur(4px)' }}
                transition={{ duration: reduce ? 0.3 : 0.8, ease: [0.22, 1, 0.36, 1] }}
                style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}
              >
                <WordStack
                  line={line}
                  lineIndex={lineIndex}
                  wordIndex={wordIndex}
                  w={w}
                  h={h}
                  palette={palette}
                  font={font}
                  scale={scale}
                  preview={preview}
                  overlay={ov}
                  reduce={reduce}
                />
              </motion.div>
            ) : null}
          </AnimatePresence>
        ) : null}
      </div>
    </div>
  )
}

const jets: ThemeDef = {
  id: 'jets',
  name: 'Space Jets',
  blurb: 'Two little jets streak through a violet nebula, trailing neon; the sung word lights up in a box.',
  font: "'Bricolage Grotesque Variable'",
  palette: {
    bg: '#0b0718',
    text: '#c9b8ff',
    highlight: '#ffffff',
    secondary: 'rgba(201,184,255,0.5)',
    accent: '#8f7cff',
  },
  keepColors: false,
  Component: Jets,
}

export default jets
