import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useReducedMotion } from '../lib/motion'
import { useLyricCursor } from '../lib/clock'
import { useSeekLine, type SeekLineProps } from '../lib/seekLine'
import type { Line, Lyrics, ThemeDef, ThemeProps, Track } from '../lib/types'

/**
 * Notebook: a spiral-bound school notebook lying on a desk, seen from above. The song is
 * handwritten onto the blue rules in ballpoint ink, word by word as it is sung: each word is
 * revealed left to right at pen speed while a pen travels along it. Every word gets its own
 * seeded tilt and baseline wobble, and a few lines per song earn a doodle (underline, circle,
 * margin star, heart). When the page is full, it flips over the spiral to a fresh one.
 *
 * Layout is computed once per size/song in pixels (canvas text metrics), so pages paginate
 * exactly and text can never run past the paper: a word too wide for a row shrinks the hand.
 */

const TOP_BAR = 56
const PAPER = '#fbf8ef'
const INK = '#1f3c9c'
const RULE = 'rgba(92,146,214,0.55)'
const MARGIN_RED = 'rgba(224,72,90,0.62)'
const FLIP_MS = 950
const PEN_EASE = 'cubic-bezier(0.37, 0.08, 0.42, 1)'
const GAP_TEXT = '~ ~ ~'

const CSS = `
@keyframes nb-write { from { clip-path: inset(-60% 100% -60% -12%) } to { clip-path: inset(-60% -12% -60% -12%) } }
@keyframes nb-draw { from { stroke-dashoffset: 1 } to { stroke-dashoffset: 0 } }
@keyframes nb-pen-a { from { transform: translate(var(--x0), var(--y)) } to { transform: translate(var(--x1), var(--y)) } }
@keyframes nb-pen-b { from { transform: translate(var(--x0), var(--y)) } to { transform: translate(var(--x1), var(--y)) } }
@keyframes nb-wobble { from { transform: translateY(calc(var(--wob) * -1)) } to { transform: translateY(var(--wob)) } }
@keyframes nb-flip { from { transform: rotateY(0deg) } to { transform: rotateY(-176deg) } }
@keyframes nb-leaf-fade { 0%, 72% { opacity: 1 } 100% { opacity: 0 } }
@keyframes nb-shade { 0% { opacity: 0 } 60% { opacity: 0.45 } 100% { opacity: 0.6 } }
@keyframes nb-fade { from { opacity: 0 } to { opacity: 1 } }
`

/** Fine paper grain, inline (no network). */
const GRAIN =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='180' height='180'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 0.42 0 0 0 0 0.38 0 0 0 0 0.3 0 0 0 0.09 0'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>\")"

// ---------- seeded randomness ----------

function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/** Deterministic 0..1 value for (seed, a, b). */
function rand(seed: number, a: number, b = 0): number {
  let x = (seed ^ Math.imul(a + 1, 0x9e3779b1) ^ Math.imul(b + 7, 0x85ebca6b)) >>> 0
  x ^= x >>> 16
  x = Math.imul(x, 0x7feb352d)
  x ^= x >>> 15
  x = Math.imul(x, 0x846ca68b)
  x ^= x >>> 16
  return (x >>> 0) / 4294967296
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

// ---------- geometry ----------

type Geo = {
  pageW: number
  pageH: number
  /** Height of the header band above the first rule. */
  header: number
  /** Rule spacing. */
  R: number
  rows: number
  holeX: number
  holeR: number
  marginX: number
  textX: number
  textW: number
  /** How far the spiral wire reaches left of the page. */
  coil: number
  pad: number
  tilt: number
}

function geometry(w: number, h: number, preview: boolean, scale: number): Geo | null {
  const availH = h - (preview ? 0 : TOP_BAR)
  if (w < 60 || availH < 60) return null
  const pad = Math.max(preview ? 6 : 8, Math.min(w, availH) * (preview ? 0.05 : 0.075))
  let pageH = availH - pad * 2
  const coil = Math.max(5, pageH * 0.035)
  const pageW = Math.min(w - pad * 2 - coil, pageH * 1.45)
  // Very narrow windows: keep a page shape instead of a thin strip.
  pageH = Math.min(pageH, pageW * 1.55)
  const header = pageH * 0.14
  const footer = pageH * 0.05
  const textH = pageH - header - footer
  const target = (preview ? textH / 3.2 : Math.max(30, pageH / 10)) * scale
  const rows = clamp(Math.floor(textH / target), 3, 16)
  const R = textH / rows
  const holeR = clamp(Math.min(R * 0.15, pageW * 0.014), 2, 9)
  const holeX = holeR * 2.2 + pageW * 0.01
  const marginX = holeX + holeR + Math.max(R * 0.8, pageW * 0.06)
  const textX = marginX + R * 0.28
  const textW = pageW - textX - Math.max(R * 0.4, pageW * 0.045)
  if (textW < R * 2) return null
  return { pageW, pageH, header, R, rows, holeX, holeR, marginX, textX, textW, coil, pad, tilt: preview ? -0.8 : -1.3 }
}

// ---------- layout ----------

type PWord = {
  key: string
  /** Order on the paper (pen animation alternates on parity). */
  n: number
  line: number
  wi: number
  text: string
  page: number
  row: number
  x: number
  w: number
  rot: number
  dy: number
  alpha: number
  dur: number
}
type PGap = { n: number; line: number; page: number; row: number; w: number }
type Doodle = { key: string; line: number; wi: number; page: number; d: string }
type Layout = {
  fs: number
  asc: number
  desc: number
  lift: number
  words: PWord[]
  gaps: PGap[]
  byKey: Map<string, PWord>
  linePage: number[]
  pages: number
  doodles: Doodle[]
  title: string
  artist: string
  titleFs: number
}

const wordsOf = (line: Line) => (line.words.length ? line.words.map((w) => w.text) : line.text.split(/\s+/).filter(Boolean))

let canvas: HTMLCanvasElement | null = null
function measurer(font: string, fs: number) {
  canvas ??= document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) return { width: (s: string) => s.length * fs * 0.42, asc: fs * 0.9, desc: fs * 0.3 }
  ctx.font = `500 ${fs}px ${font}`
  const m = ctx.measureText('Hgy')
  return {
    width: (s: string) => ctx.measureText(s).width,
    asc: m.fontBoundingBoxAscent || fs * 0.9,
    desc: m.fontBoundingBoxDescent || fs * 0.3,
  }
}

const baseline = (g: Geo, lift: number, row: number) => g.header + (row + 1) * g.R - lift

function circlePath(cx: number, cy: number, rx: number, ry: number, seed: number, li: number): string {
  const start = Math.PI * (0.95 + rand(seed, li, 9) * 0.3)
  const turn = Math.PI * 2 * (1.1 + rand(seed, li, 10) * 0.08)
  const steps = 44
  let d = ''
  for (let i = 0; i <= steps; i++) {
    const p = i / steps
    const a = start + turn * p
    const wob = 1 + 0.05 * Math.sin(a * 3 + seed) + p * 0.06
    const x = cx + Math.cos(a) * rx * wob
    const y = cy + Math.sin(a) * ry * wob
    d += `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`
  }
  return d
}

function starPath(cx: number, cy: number, r: number, seed: number, li: number): string {
  const pts = Array.from({ length: 6 }, (_, i) => {
    const a = -Math.PI / 2 + (i % 5) * ((Math.PI * 4) / 5)
    const j = 1 + (rand(seed, li, 20 + i) - 0.5) * 0.18
    return `${(cx + Math.cos(a) * r * j).toFixed(1)} ${(cy + Math.sin(a) * r * j).toFixed(1)}`
  })
  return `M${pts.join('L')}`
}

function heartPath(cx: number, cy: number, s: number): string {
  const f = (n: number) => n.toFixed(1)
  return (
    `M${f(cx)} ${f(cy + s * 0.55)}` +
    `C${f(cx - s * 1.15)} ${f(cy - s * 0.1)} ${f(cx - s * 0.55)} ${f(cy - s * 0.95)} ${f(cx)} ${f(cy - s * 0.35)}` +
    `C${f(cx + s * 0.55)} ${f(cy - s * 0.95)} ${f(cx + s * 1.15)} ${f(cy - s * 0.1)} ${f(cx + s * 0.04)} ${f(cy + s * 0.6)}`
  )
}

function layout(lyrics: Lyrics, track: Track | null, g: Geo, font: string, scale: number): Layout {
  const seed = hash(`${track?.id ?? ''}|${track?.title ?? ''}|${lyrics.lines.length}`)
  let fs = g.R * 0.98
  let m = measurer(font, fs)

  // A single word wider than a row shrinks the whole hand (never overflow the paper).
  let widest = 0
  for (const line of lyrics.lines) if (!line.gap) for (const t of wordsOf(line)) widest = Math.max(widest, m.width(t))
  if (widest > g.textW * 0.98) {
    fs *= (g.textW * 0.98) / widest
    m = measurer(font, fs)
  }
  const lift = g.R * 0.13
  const space = m.width(' ') * 1.1 + fs * 0.06
  const indent = fs * 0.7

  const words: PWord[] = []
  const gaps: PGap[] = []
  const byKey = new Map<string, PWord>()
  const linePage: number[] = []
  const doodles: Doodle[] = []
  let page = 0
  let row = 0
  let n = 0
  let lastDoodle = -5

  const at = (r: number) => ({ page: page + Math.floor(r / g.rows), row: r % g.rows })

  lyrics.lines.forEach((line, li) => {
    if (line.gap) {
      if (!lyrics.synced) {
        linePage[li] = page
        return
      }
      if (row >= g.rows) {
        page++
        row = 0
      }
      gaps.push({ n: n++, line: li, page, row, w: m.width(GAP_TEXT) })
      linePage[li] = page
      row++
      return
    }
    const texts = wordsOf(line)
    if (!texts.length) {
      linePage[li] = page
      return
    }
    // Wrap into rows first, so the whole line can move to a fresh page if it doesn't fit.
    const placed: { wi: number; x: number; w: number; r: number }[] = []
    let r = 0
    let x = 0
    texts.forEach((t, wi) => {
      const w = m.width(t)
      if (x > 0 && x + w > g.textW) {
        r++
        x = indent
      }
      const jx = (rand(seed, li * 64 + wi, 1) - 0.5) * fs * 0.08
      placed.push({ wi, x: clamp(x + jx, 0, Math.max(0, g.textW - w)), w, r })
      x += w + space * (0.85 + rand(seed, li * 64 + wi, 2) * 0.3)
    })
    if (row >= g.rows || (row > 0 && row + r + 1 > g.rows)) {
      page++
      row = 0
    }
    linePage[li] = page
    for (const p of placed) {
      const pos = at(row + p.r)
      const wd = line.words[p.wi]
      const sung = wd ? wd.end - wd.start : 400
      const chars = texts[p.wi].length
      const k = li * 64 + p.wi
      const pw: PWord = {
        key: `${li}:${p.wi}`,
        n: n++,
        line: li,
        wi: p.wi,
        text: texts[p.wi],
        page: pos.page,
        row: pos.row,
        x: p.x,
        w: p.w,
        rot: (rand(seed, k, 3) - 0.5) * 3.4,
        dy: (rand(seed, k, 4) - 0.5) * fs * 0.09,
        alpha: 0.84 + rand(seed, k, 5) * 0.16,
        dur: clamp(Math.min(sung * 0.92, 110 + chars * 70), 130, 1000),
      }
      words.push(pw)
      byKey.set(pw.key, pw)
    }

    // Doodles: about one line in six, never two lines in a row.
    if (li - lastDoodle > 1 && rand(seed, li, 6) < 0.17) {
      lastDoodle = li
      const kind = Math.floor(rand(seed, li, 7) * 4)
      const mine = words.slice(words.length - placed.length)
      const longest = mine.reduce((a, b) => (b.text.length > a.text.length ? b : a), mine[0])
      const sw = fs * 0.045
      if (kind === 0 || kind === 1) {
        const base = baseline(g, lift, longest.row) + longest.dy
        const x0 = g.textX + longest.x
        const x1 = x0 + longest.w
        const d =
          kind === 0
            ? `M${(x0 - sw * 2).toFixed(1)} ${(base + fs * 0.12).toFixed(1)}Q${((x0 + x1) / 2).toFixed(1)} ${(base + fs * 0.2).toFixed(1)} ${(x1 + sw * 3).toFixed(1)} ${(base + fs * 0.08).toFixed(1)}` +
              `M${(x0 + fs * 0.12).toFixed(1)} ${(base + fs * 0.26).toFixed(1)}Q${((x0 + x1) / 2).toFixed(1)} ${(base + fs * 0.3).toFixed(1)} ${(x1 - fs * 0.05).toFixed(1)} ${(base + fs * 0.22).toFixed(1)}`
            : circlePath((x0 + x1) / 2, base - fs * 0.24, longest.w / 2 + fs * 0.26, fs * 0.5, seed, li)
        doodles.push({ key: `d${li}`, line: li, wi: longest.wi, page: longest.page, d })
      } else if (kind === 2) {
        const first = mine[0]
        const cx = (g.holeX + g.holeR + g.marginX) / 2
        const cy = baseline(g, lift, first.row) - fs * 0.25
        const r = Math.min(g.R * 0.3, (g.marginX - g.holeX - g.holeR) * 0.36)
        doodles.push({ key: `d${li}`, line: li, wi: first.wi, page: first.page, d: starPath(cx, cy, r, seed, li) })
      } else {
        const last = mine[mine.length - 1]
        const s = fs * 0.28
        const endX = g.textX + last.x + last.w + fs * 0.45
        const room = endX + s * 1.2 < g.textX + g.textW
        const cx = room ? endX : (g.holeX + g.holeR + g.marginX) / 2
        const cy = baseline(g, lift, last.row) - fs * 0.28
        doodles.push({ key: `d${li}`, line: li, wi: last.wi, page: last.page, d: heartPath(cx, cy, room ? s : Math.min(s, g.R * 0.26)) })
      }
    }
    page = at(row + r).page
    row = at(row + r).row + 1
  })

  // Header: title and artist share one handwritten line; shrink to fit beside the printed date.
  const title = track?.title ?? 'Untitled'
  const artist = track?.artist ?? ''
  const titleMax = g.pageW - g.textX - g.pageW * 0.28
  const raw = m.width(title) + (artist ? m.width(`  — ${artist}`) * 0.62 : 0)
  const titleFs = Math.min(fs * 0.82 * Math.min(1, 1.15 / scale), (fs * titleMax) / Math.max(1, raw))
  return {
    fs,
    asc: m.asc,
    desc: m.desc,
    lift,
    words,
    gaps,
    byKey,
    linePage,
    pages: page + 1,
    doodles,
    title,
    artist,
    titleFs,
  }
}

// ---------- pieces ----------

type Mode = { kind: 'all' } | { kind: 'live'; line: number; word: number }

const shown = (mode: Mode, line: number, wi: number) =>
  mode.kind === 'all' || line < mode.line || (line === mode.line && wi <= mode.word)

const Page = memo(function Page({
  g,
  lay,
  page,
  ink,
  mode,
  animate,
  texture,
  preview,
  seekLine,
}: {
  g: Geo
  lay: Layout
  page: number
  ink: string
  mode: Mode
  animate: boolean
  texture: boolean
  preview: boolean
  seekLine: (line: number, tabStop?: boolean) => SeekLineProps
}) {
  const holes = holeYs(g)
  const lh = lay.asc + lay.desc
  const words = lay.words.filter((w) => w.page === page && shown(mode, w.line, w.wi))
  const gaps = lay.gaps.filter((p) => p.page === page && (mode.kind === 'all' || p.line <= mode.line))
  const doodles = lay.doodles.filter((d) => d.page === page && shown(mode, d.line, d.wi))
  const printed = 'rgba(92,146,214,0.85)'
  const dateSize = Math.max(7, g.header * 0.13)
  const titleBase = g.header - g.R * 0.24

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        borderRadius: Math.max(4, Math.round((g.R * 0.06) / 4) * 4),
        background: texture
          ? `linear-gradient(100deg, rgba(0,0,0,0.035), transparent 8%, transparent 85%, rgba(0,0,0,0.03)), ${GRAIN}, ${PAPER}`
          : `linear-gradient(100deg, rgba(0,0,0,0.035), transparent 8%), ${PAPER}`,
        overflow: 'hidden',
      }}
    >
      {/* Rules: a slightly stronger header rule, then one under each writing row. */}
      <div style={{ position: 'absolute', left: 0, right: 0, top: g.header - 1, height: 2, background: RULE, opacity: 0.85 }} />
      {Array.from({ length: g.rows }, (_, i) => (
        <div key={i} style={{ position: 'absolute', left: 0, right: 0, top: g.header + (i + 1) * g.R - 0.5, height: 1, background: RULE }} />
      ))}
      {/* Red margin line. */}
      <div style={{ position: 'absolute', top: 0, bottom: 0, left: g.marginX, width: 1.5, background: MARGIN_RED }} />
      {/* Punched holes (the sheet below shows through). */}
      {holes.map((y) => (
        <div
          key={y}
          style={{
            position: 'absolute',
            left: g.holeX - g.holeR,
            top: y - g.holeR,
            width: g.holeR * 2,
            height: g.holeR * 2,
            borderRadius: '50%',
            background: 'radial-gradient(circle at 62% 64%, #e9e3d4, #b9b2a2)',
            boxShadow: 'inset 1px 1.5px 2px rgba(0,0,0,0.45)',
          }}
        />
      ))}
      {/* Printed date field, top right. */}
      {!preview && (
        <div
          aria-hidden
          style={{
            position: 'absolute',
            right: g.pageW * 0.05,
            top: g.header * 0.38,
            display: 'flex',
            alignItems: 'flex-end',
            gap: dateSize * 0.5,
            fontFamily: "'Allo Sharp', system-ui, sans-serif",
            fontSize: dateSize,
            letterSpacing: '0.12em',
            color: printed,
          }}
        >
          <span>DATE</span>
          <span style={{ width: g.pageW * 0.14, borderBottom: `1px solid ${printed}`, marginBottom: dateSize * 0.2 }} />
        </div>
      )}
      {/* Header: the song title on page 1, "(cont.)" afterwards. */}
      <div
        style={{
          position: 'absolute',
          left: g.textX,
          top: titleBase - lay.asc * (lay.titleFs / lay.fs),
          fontSize: lay.titleFs,
          lineHeight: `${lh * (lay.titleFs / lay.fs)}px`,
          fontWeight: 700,
          whiteSpace: 'pre',
          color: ink,
          opacity: 0.92,
          transform: 'rotate(-1.2deg)',
          transformOrigin: 'left bottom',
        }}
      >
        {page === 0 ? (
          <>
            {lay.title}
            {lay.artist && <span style={{ fontWeight: 500, fontSize: '0.62em', opacity: 0.75 }}>{`  — ${lay.artist}`}</span>}
          </>
        ) : (
          <span style={{ fontWeight: 500, fontSize: '0.75em', opacity: 0.7 }}>(cont.)</span>
        )}
      </div>

      {words.map((w) => {
        const writing = animate && mode.kind === 'live' && w.line === mode.line && w.wi === mode.word
        return (
          <span
            key={w.key}
            // Each word is placed on its own; any word seeks to its line, but only the first is a tab stop.
            {...seekLine(w.line, w.wi === 0)}
            style={{
              position: 'absolute',
              left: g.textX + w.x,
              top: baseline(g, lay.lift, w.row) - lay.asc,
              fontSize: lay.fs,
              fontWeight: 500,
              lineHeight: `${lh}px`,
              whiteSpace: 'pre',
              color: ink,
              opacity: w.alpha,
              textShadow: `0 0 0.6px ${ink}`,
              transform: `translateY(${w.dy.toFixed(2)}px) rotate(${w.rot.toFixed(2)}deg)`,
              transformOrigin: 'left 75%',
              animation: writing ? `nb-write ${w.dur}ms ${PEN_EASE} both` : undefined,
            }}
          >
            {w.text}
          </span>
        )
      })}

      {gaps.map((p) => (
        <span
          key={`g${p.line}`}
          style={{
            position: 'absolute',
            left: g.textX,
            top: baseline(g, lay.lift, p.row) - lay.asc,
            fontSize: lay.fs,
            fontWeight: 500,
            lineHeight: `${lh}px`,
            whiteSpace: 'pre',
            color: ink,
            opacity: 0.5,
            animation: animate && mode.kind === 'live' && p.line === mode.line ? `nb-write 900ms ${PEN_EASE} both` : undefined,
          }}
        >
          {GAP_TEXT}
        </span>
      ))}

      {doodles.length > 0 && (
        <svg
          aria-hidden
          width={g.pageW}
          height={g.pageH}
          style={{ position: 'absolute', inset: 0, overflow: 'visible', pointerEvents: 'none' }}
        >
          {doodles.map((d) => (
            <path
              key={d.key}
              d={d.d}
              pathLength={1}
              fill="none"
              stroke={ink}
              strokeOpacity={0.82}
              strokeWidth={Math.max(1, lay.fs * 0.045)}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray={animate ? 1 : undefined}
              style={animate ? { animation: `nb-draw 750ms ${PEN_EASE} both` } : undefined}
            />
          ))}
        </svg>
      )}
    </div>
  )
})

function holeYs(g: Geo): number[] {
  const step = Math.max(g.holeR * 4.2, 10)
  const first = g.holeR * 3
  const n = Math.max(1, Math.floor((g.pageH - first * 2) / step) + 1)
  const span = (n - 1) * step
  const top = (g.pageH - span) / 2
  return Array.from({ length: n }, (_, i) => Math.round(top + i * step))
}

/** Spiral wire: from each hole, over the left edge of the page and back underneath. */
function Coils({ g }: { g: Geo }) {
  const ys = holeYs(g)
  const c = g.coil
  const r = g.holeR
  const hx = c + g.holeX
  const sw = Math.max(1.2, r * 0.75)
  const path = (y: number) =>
    `M${hx} ${y}C${hx - r * 1.2} ${y - r * 2.9} ${c * 0.4} ${y - r * 3.2} ${c * 0.1} ${y - r * 0.8}` +
    `C${-c * 0.05} ${y + r * 1.1} ${c * 0.55} ${y + r * 1.9} ${c + r * 0.3} ${y + r * 1.5}`
  return (
    <svg
      aria-hidden
      width={hx + r * 2}
      height={g.pageH}
      style={{ position: 'absolute', left: -c, top: 0, zIndex: 3, overflow: 'visible', pointerEvents: 'none' }}
    >
      <defs>
        <linearGradient id="nb-wire" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#f4f6f8" />
          <stop offset="0.45" stopColor="#a9b0b8" />
          <stop offset="1" stopColor="#5d646c" />
        </linearGradient>
      </defs>
      {ys.map((y) => (
        <path key={`s${y}`} d={path(y)} fill="none" stroke="rgba(0,0,0,0.28)" strokeWidth={sw} strokeLinecap="round" transform={`translate(${r * 0.5} ${r * 0.9})`} />
      ))}
      {ys.map((y) => (
        <path key={y} d={path(y)} fill="none" stroke="url(#nb-wire)" strokeWidth={sw} strokeLinecap="round" />
      ))}
    </svg>
  )
}

/** A ballpoint pen, tip at the element's origin, body slanting down and to the right. */
function PenShape({ len }: { len: number }) {
  const h = len / 10
  return (
    <svg
      aria-hidden
      width={len}
      height={h}
      viewBox="0 0 160 16"
      style={{
        position: 'absolute',
        left: 0,
        top: -h / 2,
        transform: 'rotate(31deg)',
        transformOrigin: `0 ${h / 2}px`,
        filter: `drop-shadow(${len * 0.06}px ${len * 0.1}px ${len * 0.03}px rgba(0,0,0,0.28))`,
        overflow: 'visible',
      }}
    >
      <defs>
        <linearGradient id="nb-barrel" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.95" />
          <stop offset="0.5" stopColor="#dfe6f0" stopOpacity="0.9" />
          <stop offset="1" stopColor="#aab6c8" stopOpacity="0.95" />
        </linearGradient>
        <linearGradient id="nb-cone" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#e9ecef" />
          <stop offset="1" stopColor="#7d858e" />
        </linearGradient>
      </defs>
      <circle cx="1.2" cy="8" r="1.2" fill="#2b2f36" />
      <path d="M2 8 L15 4.6 L15 11.4 Z" fill="url(#nb-cone)" />
      <rect x="14" y="3.4" width="34" height="9.2" rx="2.5" fill="#2c4aa8" />
      {[20, 26, 32, 38].map((x) => (
        <rect key={x} x={x} y="3.6" width="1.6" height="8.8" fill="rgba(255,255,255,0.18)" />
      ))}
      <rect x="47" y="3" width="102" height="10" rx="3" fill="url(#nb-barrel)" stroke="rgba(70,90,130,0.35)" strokeWidth="0.6" />
      <rect x="49" y="7.1" width="92" height="1.8" rx="0.9" fill={INK} opacity="0.8" />
      <rect x="147" y="3.6" width="13" height="8.8" rx="2.6" fill="#2c4aa8" />
    </svg>
  )
}

type PenState = { writing: true; x0: number; x1: number; y: number; dur: number; n: number } | { writing: false; x: number; y: number }

function Pen({ pen, g, hidden }: { pen: PenState; g: Geo; hidden: boolean }) {
  const len = g.R * 3.8
  const wob = Math.max(0.6, g.R * 0.035)
  const style: React.CSSProperties = pen.writing
    ? ({
        '--x0': `${pen.x0}px`,
        '--x1': `${pen.x1}px`,
        '--y': `${pen.y}px`,
        transform: `translate(${pen.x1}px, ${pen.y}px)`,
        animation: `${pen.n % 2 ? 'nb-pen-a' : 'nb-pen-b'} ${pen.dur}ms ${PEN_EASE} both`,
      } as React.CSSProperties)
    : { transform: `translate(${pen.x}px, ${pen.y}px)`, transition: 'transform 420ms cubic-bezier(0.3, 0.7, 0.3, 1)' }
  return (
    <div
      aria-hidden
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        width: 0,
        height: 0,
        zIndex: 4,
        pointerEvents: 'none',
        opacity: hidden ? 0 : 1,
        transition: `opacity 250ms ease${pen.writing ? '' : ', transform 420ms cubic-bezier(0.3, 0.7, 0.3, 1)'}`,
        ...style,
      }}
    >
      <div
        style={
          {
            '--wob': `${wob}px`,
            position: 'absolute',
            animation: pen.writing ? 'nb-wobble 110ms ease-in-out infinite alternate' : undefined,
          } as React.CSSProperties
        }
      >
        <PenShape len={len} />
      </div>
    </div>
  )
}

/** Sheets under the top page, peeking out at the edges. */
function Under({ g }: { g: Geo }) {
  const off = Math.max(2, g.R * 0.06)
  return (
    <>
      {[2, 1].map((i) => (
        <div
          key={i}
          style={{
            position: 'absolute',
            inset: 0,
            transform: `translate(${off * i}px, ${off * i * 1.3}px)`,
            borderRadius: Math.max(4, Math.round((g.R * 0.06) / 4) * 4),
            background: i === 2 ? '#e6e0d1' : '#f0ebdf',
            boxShadow: i === 2 ? '0 24px 48px rgba(0,0,0,0.38), 0 8px 16px rgba(0,0,0,0.24)' : '0 1px 2px rgba(0,0,0,0.15)',
          }}
        />
      ))}
    </>
  )
}

function useFontTick(font: string) {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let alive = true
    const bump = () => alive && setTick((t) => t + 1)
    document.fonts?.load(`500 40px ${font}`).then(bump, () => {})
    document.fonts?.ready.then(bump)
    return () => {
      alive = false
    }
  }, [font])
  return tick
}

// ---------- theme ----------

function Notebook({ lyrics, track, palette, font, scale, preview }: ThemeProps) {
  const reduce = useReducedMotion()
  const overlay = palette.bg === 'transparent'
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const wrapRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const fontTick = useFontTick(font)
  const seekLine = useSeekLine(lyrics, preview)

  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const read = () => setSize((s) => (s && s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }))
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const g = useMemo(() => (size ? geometry(size.w, size.h, !!preview, scale) : null), [size, preview, scale])
  const lay = useMemo(
    () => {
      // fontTick: re-measure once the handwriting font has loaded.
      void fontTick
      return g ? layout(lyrics, track, g, font, scale) : null
    },
    [g, lyrics, track, font, scale, fontTick],
  )

  const synced = lyrics.synced
  const animate = !preview && !reduce
  // Custom colours still apply to the ink; over the desktop the paper stays paper, so keep blue ink.
  const ink = overlay ? INK : palette.text

  // Which page the singing is on.
  let target = 0
  if (lay && synced && lineIndex >= 0) {
    const w = wordIndex >= 0 ? lay.byKey.get(`${lineIndex}:${wordIndex}`) : undefined
    target = w?.page ?? lay.linePage[lineIndex] ?? 0
  }
  const [page, setPage] = useState(target)
  const [flip, setFlip] = useState<{ from: number; id: number } | null>(null)
  if (page !== target) {
    setFlip(animate && target > page ? { from: page, id: (flip?.id ?? 0) + 1 } : null)
    setPage(target)
  }

  const desk = overlay
    ? 'transparent'
    : `radial-gradient(120% 95% at 28% 8%, rgba(255,236,200,0.14), transparent 60%), radial-gradient(140% 120% at 50% 50%, transparent 55%, rgba(0,0,0,0.35)), ${palette.bg}`

  let body: React.ReactNode = null
  if (g && lay && synced) {
    const mode: Mode = { kind: 'live', line: lineIndex, word: wordIndex }
    // Pen: writing the current word (or the instrumental squiggle), else resting after the last stroke.
    let pen: PenState | null = null
    if (animate) {
      const cur = lineIndex >= 0 && wordIndex >= 0 ? lay.byKey.get(`${lineIndex}:${wordIndex}`) : undefined
      const gap = lyrics.lines[lineIndex]?.gap ? lay.gaps.find((p) => p.line === lineIndex) : undefined
      if (cur && cur.page === page) {
        const y = baseline(g, lay.lift, cur.row) + cur.dy
        pen = { writing: true, x0: g.textX + cur.x, x1: g.textX + cur.x + cur.w, y, dur: cur.dur, n: cur.n }
      } else if (gap && gap.page === page) {
        pen = { writing: true, x0: g.textX, x1: g.textX + gap.w, y: baseline(g, lay.lift, gap.row), dur: 900, n: gap.n }
      } else {
        // Rest after the latest stroke on this page (words and instrumental squiggles, in writing order).
        let last: { n: number; x: number; y: number } | null = null
        for (const w of lay.words) {
          if (w.page !== page || !shown(mode, w.line, w.wi) || (last && w.n < last.n)) continue
          last = { n: w.n, x: g.textX + w.x + w.w + lay.fs * 0.15, y: baseline(g, lay.lift, w.row) + w.dy }
        }
        for (const p of lay.gaps) {
          if (p.page !== page || p.line > lineIndex || (last && p.n < last.n)) continue
          last = { n: p.n, x: g.textX + p.w + lay.fs * 0.15, y: baseline(g, lay.lift, p.row) }
        }
        pen = last ? { writing: false, x: last.x, y: last.y } : { writing: false, x: g.textX + lay.fs * 0.2, y: baseline(g, lay.lift, 0) }
      }
    }

    body = (
      <div
        style={{
          position: 'relative',
          width: g.pageW,
          height: g.pageH,
          marginLeft: g.coil,
          transform: `rotate(${g.tilt}deg)`,
          perspective: g.pageW * 3,
        }}
      >
        <Under g={g} />
        <div
          key={reduce && !preview ? `p${page}` : 'live'}
          style={{
            position: 'absolute',
            inset: 0,
            boxShadow: '0 1px 2px rgba(0,0,0,0.12)',
            borderRadius: Math.max(4, Math.round((g.R * 0.06) / 4) * 4),
            animation: reduce && !preview ? 'nb-fade 320ms ease both' : undefined,
          }}
        >
          <Page g={g} lay={lay} page={page} ink={ink} mode={mode} animate={animate} texture={!preview} preview={!!preview} seekLine={seekLine} />
        </div>
        {flip && (
          <div
            key={flip.id}
            onAnimationEnd={(e) => e.target === e.currentTarget && setFlip(null)}
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 2,
              transformOrigin: `${g.holeX}px 50%`,
              transformStyle: 'preserve-3d',
              animation: `nb-flip ${FLIP_MS}ms cubic-bezier(0.5, 0.05, 0.25, 1) forwards`,
            }}
          >
            {/* Opacity lives on the faces: on the 3D leaf itself it would flatten preserve-3d. */}
            <div style={{ position: 'absolute', inset: 0, backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden' }}>
              <Page g={g} lay={lay} page={flip.from} ink={ink} mode={{ kind: 'all' }} animate={false} texture preview={false} seekLine={seekLine} />
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  background: 'linear-gradient(to left, rgba(40,30,20,0.5), rgba(40,30,20,0.1) 60%, transparent)',
                  animation: `nb-shade ${FLIP_MS}ms ease-in forwards`,
                }}
              />
            </div>
            <div
              style={{
                position: 'absolute',
                inset: 0,
                transform: 'rotateY(180deg)',
                backfaceVisibility: 'hidden',
                WebkitBackfaceVisibility: 'hidden',
                animation: `nb-leaf-fade ${FLIP_MS}ms linear forwards`,
                borderRadius: Math.max(4, Math.round((g.R * 0.06) / 4) * 4),
                // The back of the sheet: blank, with the rules faintly showing through.
                background: `linear-gradient(to right, rgba(0,0,0,0.12), transparent 40%), repeating-linear-gradient(to bottom, transparent 0 ${g.R - 1}px, rgba(92,146,214,0.16) ${g.R - 1}px ${g.R}px) 0 ${g.header}px / 100% ${g.rows * g.R}px no-repeat, ${PAPER}`,
              }}
            />
          </div>
        )}
        <Coils g={g} />
        {pen && <Pen pen={pen} g={g} hidden={!!flip} />}
      </div>
    )
  } else if (g && lay) {
    // Plain lyrics: every page already written, stacked down a scrollable desk.
    body = (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: g.pad, padding: `${g.pad}px 0` }}>
        {Array.from({ length: lay.pages }, (_, p) => (
          <div key={p} style={{ position: 'relative', width: g.pageW, height: g.pageH, marginLeft: g.coil, flexShrink: 0 }}>
            <Under g={g} />
            <Page g={g} lay={lay} page={p} ink={ink} mode={{ kind: 'all' }} animate={false} texture={!preview} preview={!!preview} seekLine={seekLine} />
            <Coils g={g} />
          </div>
        ))}
      </div>
    )
  }

  return (
    <div
      ref={wrapRef}
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        containerType: 'size',
        background: desk,
        fontFamily: font,
      }}
    >
      <style>{CSS}</style>
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          top: preview ? 0 : TOP_BAR,
          overflowY: synced ? 'hidden' : 'auto',
          display: synced ? 'grid' : 'block',
          placeItems: 'center',
        }}
      >
        {body}
      </div>
    </div>
  )
}

const notebook: ThemeDef = {
  id: 'notebook',
  name: 'Notebook',
  blurb: 'Handwritten in blue ballpoint on a spiral notebook, word by word, with the odd doodle.',
  font: "Caveat, 'Segoe Print', cursive",
  palette: {
    bg: '#2a2e35',
    text: INK,
    highlight: '#e0485a',
    secondary: 'rgba(31,60,156,0.5)',
    accent: '#e0485a',
  },
  keepColors: true,
  artColors: { bg: 'bg' },
  ownBackground: true,
  Component: Notebook,
}

export default notebook
