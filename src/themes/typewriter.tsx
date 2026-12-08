import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useReducedMotion } from '../lib/motion'
import { Bell } from 'lucide-react'
import { progress, useLyricCursor, useNow } from '../lib/clock'
import { useSeekLine } from '../lib/seekLine'
import type { Line, Lyrics, ThemeDef, ThemeProps, Track } from '../lib/types'

/**
 * Typewriter: a close-up of a sheet rolled into a manual typewriter. The characters of each
 * word strike the paper across that word's sung duration, each with its own ink weight and
 * slight misalignment. The carriage creeps left as a line is typed, returns with a little
 * bell pulse at each new line, and the paper rolls up one line so earlier lyrics stay on the
 * sheet above until they run off the top. The ribbon, card holder and typebar fan sit at the
 * bottom edge.
 *
 * Monospace layout: the column count is computed from the measured character width, so a typed
 * row can never run past the paper or the window, whatever the window size or text scale.
 */

const TOP_BAR = 56
const PAPER = '#f3ead6'
const INK = '#201b16'
const RIBBON_RED = '#a8231b'
/** Share of a row's typed width the carriage (paper) moves left; the strike point drifts right by the rest. */
const CARRIAGE = 0.5
const RETURN_MS = 430
const GAP_TEXT = '* * *'

const CSS = `
@keyframes tw-strike { from { translate: 0 -0.07em; scale: 1.14; opacity: 0.15 } to { translate: 0 0; scale: 1 } }
@keyframes tw-lift { 0% { transform: translateY(0) } 35% { transform: translateY(-55%) } 100% { transform: translateY(0) } }
@keyframes tw-ding {
  0% { transform: rotate(0deg) scale(1) }
  12% { transform: rotate(-20deg) scale(1.18) }
  30% { transform: rotate(15deg) scale(1.12) }
  48% { transform: rotate(-9deg) scale(1.06) }
  66% { transform: rotate(5deg) scale(1.02) }
  100% { transform: rotate(0deg) scale(1) }
}
@keyframes tw-ring { from { transform: scale(0.6); opacity: 0.7 } to { transform: scale(1.9); opacity: 0 } }
`

const GRAIN =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.75' numOctaves='3' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 0.38 0 0 0 0 0.3 0 0 0 0 0.2 0 0 0 0.11 0'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>\")"

// ---------- seeded randomness ----------

function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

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
  W: number
  /** Height of the whole theme area. */
  H: number
  fs: number
  /** Character advance. */
  cw: number
  cols: number
  rowH: number
  /** Screen x where a row starts when the carriage is home. */
  home: number
  marginX: number
  paperW: number
  deckH: number
  deckTop: number
  /** Screen y of the centre of the row being typed. */
  strikeY: number
}

let canvas: HTMLCanvasElement | null = null
function charWidth(font: string, fs: number): number {
  canvas ??= document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) return fs * 0.6
  ctx.font = `400 ${fs}px ${font}`
  // Widest common glyph: safe even if a proportional font is chosen.
  return Math.max(ctx.measureText('M').width, ctx.measureText('W').width, fs * 0.5)
}

function geometry(w: number, h: number, preview: boolean, scale: number, font: string): Geo | null {
  // The sheet runs to the window's top edge (old lines roll away under the auto-hiding top bar),
  // but sizes are based on the area below the bar.
  const H = h
  const usable = h - (preview ? 0 : TOP_BAR)
  if (w < 80 || usable < 60) return null
  let fs = (preview ? Math.min(w * 0.06, usable * 0.1) : Math.min(w * 0.04, usable * 0.07)) * scale
  fs = Math.max(8, fs)
  let cw = charWidth(font, fs)
  // The typed block is at most 60% of the width: with the carriage moving half of it, the
  // row start and end both stay on screen (see CARRIAGE).
  const room = w * 0.6
  let cols = Math.floor(room / cw)
  if (cols < 12) {
    fs *= cols / 12
    cw = charWidth(font, fs)
    cols = 12
  }
  cols = Math.min(cols, 46)
  const L = cols * cw
  // Over a row the text spans [home - CARRIAGE*L, home + L] on screen: centre that range.
  const home = w / 2 - (L * (1 - CARRIAGE)) / 2
  const marginX = Math.max(cw * 2.5, w * 0.035)
  const rowH = fs * (preview ? 1.45 : 1.6)
  const deckH = clamp(usable * 0.2, 34, 190)
  const deckTop = H - deckH
  const strikeY = deckTop - rowH * 0.72
  return { W: w, H, fs, cw, cols, rowH, home, marginX, paperW: L + marginX * 2, deckH, deckTop, strikeY }
}

// ---------- rows ----------

type Row = {
  key: string
  text: string
  /** Lyric line index, -1 for the typed header. */
  line: number
  /** Index of this row's first character in the line's display string. */
  offset: number
  /** When this row's first character is struck (for the carriage-return timing). */
  start: number
  underline?: boolean
  seed: number
}

const display = (line: Line) => (line.gap ? GAP_TEXT : line.words.map((w) => w.text).join(' ') || line.text)

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff

function wrap(text: string, cols: number): { text: string; offset: number }[] {
  const out: { text: string; offset: number }[] = []
  let i = 0
  while (i < text.length) {
    if (text.length - i <= cols) {
      out.push({ text: text.slice(i), offset: i })
      break
    }
    const cut = text.lastIndexOf(' ', i + cols)
    if (cut <= i) {
      // Don't split an emoji's surrogate pair across rows.
      const end = isHigh(text.charCodeAt(i + cols - 1)) ? i + cols - 1 : i + cols
      out.push({ text: text.slice(i, end), offset: i })
      i = end
    } else {
      out.push({ text: text.slice(i, cut), offset: i })
      i = cut + 1
    }
  }
  if (!out.length) out.push({ text: '', offset: 0 })
  return out
}

/** Time the character at `offset` of the line starts being typed. */
function charStart(line: Line, offset: number): number {
  let pos = 0
  for (const w of line.words) {
    if (offset < pos + w.text.length + 1) return w.start
    pos += w.text.length + 1
  }
  return line.start
}

type Model = { rows: Row[]; lineRows: [number, number][]; firstLyric: number }

function buildRows(lyrics: Lyrics, track: Track | null, cols: number): Model {
  const rows: Row[] = []
  const lineRows: [number, number][] = []
  const songSeed = hash(`${track?.id ?? ''}|${track?.title ?? ''}`)
  const title = (track?.title ?? 'Untitled').toUpperCase()
  wrap(title, cols).forEach((r, i) => rows.push({ key: `t${i}`, text: r.text, line: -1, offset: 0, start: 0, underline: true, seed: songSeed + i }))
  if (track?.artist) wrap(`by ${track.artist}`, cols).forEach((r, i) => rows.push({ key: `a${i}`, text: r.text, line: -1, offset: 0, start: 0, seed: songSeed + 50 + i }))
  rows.push({ key: 'b', text: '', line: -1, offset: 0, start: 0, seed: 0 })
  const firstLyric = rows.length
  lyrics.lines.forEach((line, li) => {
    if (line.gap && !lyrics.synced) {
      lineRows[li] = [rows.length, rows.length - 1]
      return
    }
    const text = display(line)
    const parts = line.gap ? [{ text: ' '.repeat(Math.max(0, Math.floor((cols - GAP_TEXT.length) / 2))) + GAP_TEXT, offset: 0 }] : wrap(text, cols)
    const a = rows.length
    parts.forEach((p, i) =>
      rows.push({
        key: `${li}:${i}`,
        text: p.text,
        line: li,
        offset: p.offset,
        start: line.gap ? line.start : charStart(line, p.offset),
        seed: songSeed ^ hash(`${li}:${i}`),
      }),
    )
    lineRows[li] = [a, rows.length - 1]
  })
  return { rows, lineRows, firstLyric }
}

/** How many characters of the line's display string are typed at time t. */
function typedCount(line: Line, t: number, cols: number): number {
  if (t < line.start) return 0
  if (line.gap) {
    const pad = Math.max(0, Math.floor((cols - GAP_TEXT.length) / 2))
    const span = Math.min(1500, Math.max(300, line.end - line.start))
    return pad + Math.round(progress(t, line.start, line.start + span) * GAP_TEXT.length)
  }
  let n = 0
  for (let i = 0; i < line.words.length; i++) {
    const w = line.words[i]
    const sep = i < line.words.length - 1 ? 1 : 0
    if (t >= w.end) {
      n += w.text.length + sep
      continue
    }
    if (t >= w.start) n += Math.round(progress(t, w.start, w.end) * w.text.length)
    break
  }
  return n
}

// ---------- pieces ----------

/** One typed row. Memoised: only the row being typed re-renders while its characters arrive. */
const TypedRow = memo(function TypedRow({
  text,
  visible,
  seed,
  ink,
  animate,
  underline,
}: {
  text: string
  visible: number
  seed: number
  ink: string
  animate: boolean
  underline?: boolean
}) {
  const out: React.ReactNode[] = []
  for (let i = 0; i < visible && i < text.length; i++) {
    // Keep surrogate pairs (emoji) together as one character.
    const ch = isHigh(text.charCodeAt(i)) ? text.slice(i, i + 2) : text[i]
    if (ch === ' ') {
      out.push(' ')
      continue
    }
    const r1 = rand(seed, i, 1)
    const r2 = rand(seed, i, 2)
    const r3 = rand(seed, i, 3)
    const r4 = rand(seed, i, 4)
    const style: React.CSSProperties = {
      display: 'inline-block',
      opacity: 0.7 + r1 * 0.3,
      transform: `translate(${((r2 - 0.5) * 0.06).toFixed(3)}em, ${((r3 - 0.5) * 0.08).toFixed(3)}em) rotate(${((r4 - 0.5) * 2).toFixed(2)}deg)`,
      textShadow: `0 0 0.04em color-mix(in srgb, ${ink} 55%, transparent)`,
      animation: animate && i === visible - 1 ? 'tw-strike 110ms ease-out both' : undefined,
    }
    const r5 = rand(seed, i, 5)
    if (r5 < 0.12) {
      // Uneven strike: one half of the letter lighter than the other.
      const top = r5 < 0.06
      style.backgroundImage = `linear-gradient(${top ? 'to bottom' : 'to top'}, color-mix(in srgb, ${ink} 45%, transparent), ${ink} 70%)`
      style.backgroundClip = 'text'
      style.WebkitBackgroundClip = 'text'
      style.color = 'transparent'
      style.textShadow = 'none'
    } else if (r5 > 0.95) {
      // Double strike: the type bar bounced.
      style.textShadow = `0.035em 0.01em 0 color-mix(in srgb, ${ink} 45%, transparent)`
    }
    out.push(
      <span key={i} style={style}>
        {ch}
      </span>,
    )
    if (ch.length === 2) i++ // skip the low surrogate we already used
  }
  return (
    <>
      {out}
      {underline && visible > 0 && (
        <span aria-hidden style={{ position: 'absolute', left: 0, top: '0.12em', opacity: 0.8 }}>
          {'_'.repeat(Math.min(visible, text.length))}
        </span>
      )}
    </>
  )
})

/** Bottom of the machine: ribbon, chrome card holder at the strike point, typebar fan, bell. */
function Deck({
  g,
  strikeX,
  hits,
  ret,
  preview,
  animate,
  moveTransition,
}: {
  g: Geo
  strikeX: number
  hits: number
  ret: number
  preview: boolean
  animate: boolean
  moveTransition: string
}) {
  const ribbonH = Math.max(4, g.rowH * 0.3)
  const ribbonTop = g.deckTop - ribbonH * 0.35
  const holderW = g.cw * 6.5
  const holderH = Math.max(8, g.rowH * 0.62)
  const fanW = g.deckH * 3.6
  const bars = preview ? 14 : 24
  const fanCx = fanW / 2
  const fanCy = g.deckH * 2.15
  const fanR = g.deckH * 1.75
  const tipY = g.deckH * 0.32
  const bell = Math.max(10, g.deckH * 0.24)
  const strike = { transform: `translateX(${strikeX}px)`, transition: moveTransition }

  return (
    <div aria-hidden style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, pointerEvents: 'none' }}>
      {/* Machine body. */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          top: g.deckTop,
          bottom: 0,
          background: 'linear-gradient(to bottom, #3a3631, #1d1b18 22%, #121110)',
          boxShadow: '0 -1px 0 rgba(255,255,255,0.18), 0 -10px 24px rgba(0,0,0,0.35)',
        }}
      />
      {/* Typebar fan, converging on the strike point. */}
      <div style={{ position: 'absolute', left: 0, top: g.deckTop, ...strike }}>
        <svg
          width={fanW}
          height={g.deckH}
          style={{ position: 'absolute', left: -fanW / 2, top: 0, overflow: 'hidden', filter: preview ? undefined : 'blur(0.6px)' }}
        >
          <defs>
            <linearGradient id="tw-bar" x1="0" y1="1" x2="0" y2="0">
              <stop offset="0" stopColor="#1a1816" />
              <stop offset="0.7" stopColor="#5d5852" />
              <stop offset="1" stopColor="#8e8981" />
            </linearGradient>
          </defs>
          {Array.from({ length: bars }, (_, i) => {
            const a = Math.PI * (1.08 + (0.84 * i) / (bars - 1))
            const x0 = fanCx + Math.cos(a) * fanR
            const y0 = fanCy + Math.sin(a) * fanR
            const k = 0.78
            const x1 = x0 + (fanCx - x0) * k
            const y1 = y0 + (tipY - y0) * k
            return (
              <g key={i}>
                <line x1={x0} y1={y0} x2={x1} y2={y1} stroke="url(#tw-bar)" strokeWidth={Math.max(1.2, g.deckH * 0.028)} strokeLinecap="round" />
                <circle cx={x1} cy={y1} r={Math.max(1.2, g.deckH * 0.022)} fill="#9b958c" />
              </g>
            )
          })}
          <ellipse cx={fanCx} cy={g.deckH} rx={fanW * 0.42} ry={g.deckH * 0.5} fill="rgba(0,0,0,0.35)" />
        </svg>
      </div>
      {/* Ribbon running across the machine: black over red. */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          top: ribbonTop,
          height: ribbonH,
          background: `repeating-linear-gradient(90deg, rgba(255,255,255,0.04) 0 1px, transparent 1px 3px), linear-gradient(to bottom, #1c1a18 0 50%, ${RIBBON_RED} 50% 100%)`,
          boxShadow: '0 2px 4px rgba(0,0,0,0.45)',
          opacity: 0.95,
        }}
      />
      {/* Card holder (chrome) at the strike point, with the ribbon vibrator jumping on each keystroke. */}
      <div style={{ position: 'absolute', left: 0, top: g.deckTop - holderH * 0.42, ...strike }}>
        <div
          style={{
            position: 'absolute',
            left: -holderW / 2,
            width: holderW,
            height: holderH,
            background: 'linear-gradient(to bottom, #fbfbfa, #c9c6c0 35%, #8f8b84 75%, #6b6761)',
            clipPath: 'polygon(0 0, 38% 0, 46% 34%, 54% 34%, 62% 0, 100% 0, 92% 100%, 8% 100%)',
            filter: 'drop-shadow(0 2px 3px rgba(0,0,0,0.5))',
          }}
        />
        <div
          key={animate ? hits : 0}
          style={{
            position: 'absolute',
            left: -g.cw * 0.7,
            top: holderH * 0.36,
            width: g.cw * 1.4,
            height: ribbonH,
            background: `linear-gradient(to bottom, #1c1a18 0 50%, ${RIBBON_RED} 50% 100%)`,
            borderRadius: 0,
            animation: animate && hits > 0 ? 'tw-lift 120ms ease-out' : undefined,
          }}
        />
      </div>
      {/* Margin bell: a visual "ding" on every carriage return. */}
      {!preview && (
        <div
          style={{
            position: 'absolute',
            right: Math.max(16, g.W * 0.04),
            top: g.deckTop + g.deckH * 0.42,
            width: bell,
            height: bell,
            color: '#c9a24a',
          }}
        >
          {animate && ret > 0 && (
            <span
              key={`r${ret}`}
              style={{
                position: 'absolute',
                inset: -bell * 0.25,
                borderRadius: '50%',
                border: '1.5px solid rgba(201,162,74,0.7)',
                animation: 'tw-ring 650ms ease-out both',
              }}
            />
          )}
          <Bell
            key={animate ? `b${ret}` : 'b'}
            style={{
              width: '100%',
              height: '100%',
              transformOrigin: '50% 10%',
              filter: 'drop-shadow(0 1px 1px rgba(0,0,0,0.6))',
              animation: animate && ret > 0 ? 'tw-ding 700ms ease-out both' : undefined,
            }}
            strokeWidth={2}
          />
        </div>
      )}
    </div>
  )
}

function useFontTick(font: string) {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let alive = true
    const bump = () => alive && setTick((t) => t + 1)
    document.fonts?.load(`400 40px ${font}`).then(bump, () => {})
    document.fonts?.ready.then(bump)
    return () => {
      alive = false
    }
  }, [font])
  return tick
}

/** The sheet, re-rendered every frame so characters land across each word's duration. */
function Sheet({
  g,
  model,
  lyrics,
  lineIndex,
  ink,
  preview,
  reduce,
}: {
  g: Geo
  model: Model
  lyrics: Lyrics
  lineIndex: number
  ink: string
  preview: boolean
  reduce: boolean
}) {
  const synced = lyrics.synced
  const t = useNow(synced && !preview)
  const { rows, lineRows, firstLyric } = model
  const animate = !preview && !reduce
  const seekLine = useSeekLine(lyrics, preview)

  // Which row is under the type guide, and how much of it is typed.
  let cur = Math.min(firstLyric, rows.length - 1)
  let typed = 0
  let n = 0
  if (!synced) {
    cur = rows.length - 1
  } else if (lineIndex >= 0 && lineRows[lineIndex]) {
    const line = lyrics.lines[lineIndex]
    const [a, b] = lineRows[lineIndex]
    n = typedCount(line, t, g.cols)
    cur = a
    for (let r = a; r <= b; r++) if (rows[r].offset < n) cur = r
    typed = clamp(n - rows[cur].offset, 0, rows[cur].text.length)
  }

  const curRow = rows[cur]
  const returning = synced && curRow && curRow.line >= 0 && t >= curRow.start && t - curRow.start < RETURN_MS
  const moveTransition = reduce
    ? 'none'
    : returning
      ? `transform ${RETURN_MS}ms cubic-bezier(0.55, 0, 0.15, 1)`
      : 'transform 70ms linear'

  const carriageX = synced ? -CARRIAGE * typed * g.cw : 0
  const strikeX = g.home + (synced ? typed : 0) * g.cw * (1 - CARRIAGE) + g.cw / 2
  const topMargin = g.rowH * 1.6
  // Synced: keep the current row on the type guide. Plain lyrics: the sheet scrolls from its top.
  const paperY = synced ? g.strikeY - (topMargin + cur * g.rowH + g.rowH / 2) : g.rowH * 0.8
  const paperH = synced ? g.H - paperY + 8 : topMargin + rows.length * g.rowH + g.deckH + g.rowH * 2

  // Only rows that can be on screen.
  const above = Math.ceil(Math.max(0, g.strikeY) / g.rowH) + 2
  const from = synced ? Math.max(0, cur - above) : 0
  const visibleRows = rows.slice(from, cur + 1)

  const rowVisible = (r: Row, i: number) => {
    if (!synced || r.line < 0) return r.text.length
    if (i < cur) return r.text.length
    return typed
  }

  return (
    <>
      {/* Platen behind the paper, visible beside it. */}
      <div
        aria-hidden
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          top: g.deckTop - g.rowH * 1.7,
          height: g.rowH * 1.7 + 4,
          background: 'linear-gradient(to bottom, #090807, #2b2926 38%, #151412 70%, #070606)',
        }}
      />
      <div
        style={{
          position: synced ? 'absolute' : 'relative',
          left: 0,
          top: 0,
          width: g.paperW,
          height: paperH,
          transform: `translate(${g.home - g.marginX + carriageX}px, ${paperY}px)`,
          transition: moveTransition,
          background: preview
            ? PAPER
            : `linear-gradient(90deg, rgba(90,60,30,0.10), transparent 4%, transparent 96%, rgba(90,60,30,0.12)), ${GRAIN}, ${PAPER}`,
          boxShadow: '0 0 0 1px rgba(80,60,40,0.08), 0 18px 40px rgba(0,0,0,0.45), 0 4px 10px rgba(0,0,0,0.3)',
          color: ink,
          fontSize: g.fs,
          lineHeight: `${g.rowH}px`,
          whiteSpace: 'pre',
        }}
      >
        {visibleRows.map((r, k) => {
          const i = from + k
          return (
            <div key={r.key} {...seekLine(r.line, r.offset === 0)} style={{ position: 'absolute', left: g.marginX, top: topMargin + i * g.rowH, height: g.rowH }}>
              <TypedRow
                text={r.text}
                visible={rowVisible(r, i)}
                seed={r.seed}
                ink={ink}
                animate={animate && synced && i === cur}
                underline={r.underline}
              />
            </div>
          )
        })}
      </div>
      {/* The sheet curving onto the platen. */}
      <div
        aria-hidden
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          top: g.deckTop - g.rowH * 1.1,
          height: g.rowH * 1.1,
          background: 'linear-gradient(to bottom, transparent, rgba(40,28,16,0.22))',
          pointerEvents: 'none',
        }}
      />
      <Deck
        g={g}
        strikeX={strikeX}
        hits={synced ? n : 0}
        ret={synced && lineIndex >= 0 ? cur : 0}
        preview={preview}
        animate={animate && synced}
        moveTransition={moveTransition}
      />
    </>
  )
}

// ---------- theme ----------

function Typewriter({ lyrics, track, palette, font, scale, preview }: ThemeProps) {
  const reduce = !!useReducedMotion()
  const overlay = palette.bg === 'transparent'
  const { lineIndex } = useLyricCursor(lyrics)
  const wrapRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const fontTick = useFontTick(font)

  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const read = () => setSize((s) => (s && s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }))
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const g = useMemo(() => {
    // fontTick: re-measure once the typewriter font has loaded.
    void fontTick
    return size ? geometry(size.w, size.h, !!preview, scale, font) : null
  }, [size, preview, scale, font, fontTick])
  const model = useMemo(() => (g ? buildRows(lyrics, track, g.cols) : null), [g, lyrics, track])
  const ink = overlay ? INK : palette.text

  return (
    <div
      ref={wrapRef}
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        containerType: 'size',
        background: overlay
          ? 'transparent'
          : `radial-gradient(110% 80% at 50% 30%, rgba(255,226,180,0.10), transparent 65%), ${palette.bg}`,
        fontFamily: font,
      }}
    >
      <style>{CSS}</style>
      {g && model && (
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            top: 0,
            paddingTop: lyrics.synced || preview ? 0 : TOP_BAR,
            overflowX: 'hidden',
            overflowY: lyrics.synced ? 'hidden' : 'auto',
          }}
        >
          {lyrics.synced ? (
            <Sheet g={g} model={model} lyrics={lyrics} lineIndex={lineIndex} ink={ink} preview={!!preview} reduce={reduce} />
          ) : (
            <PlainSheet g={g} model={model} ink={ink} preview={!!preview} />
          )}
        </div>
      )}
    </div>
  )
}

/** Plain (unsynced) lyrics: the whole sheet already typed, scrollable, with the machine pinned below. */
function PlainSheet({ g, model, ink, preview }: { g: Geo; model: Model; ink: string; preview: boolean }) {
  const topMargin = g.rowH * 1.6
  return (
    <>
      <div
        style={{
          position: 'relative',
          marginTop: g.rowH * 0.8,
          marginLeft: (g.W - g.paperW) / 2,
          width: g.paperW,
          height: topMargin + model.rows.length * g.rowH + g.deckH + g.rowH,
          background: preview ? PAPER : `${GRAIN}, ${PAPER}`,
          boxShadow: '0 18px 40px rgba(0,0,0,0.45)',
          color: ink,
          fontSize: g.fs,
          lineHeight: `${g.rowH}px`,
          whiteSpace: 'pre',
        }}
      >
        {model.rows.map((r, i) => (
          <div key={r.key} style={{ position: 'absolute', left: g.marginX, top: topMargin + i * g.rowH, height: g.rowH }}>
            <TypedRow text={r.text} visible={r.text.length} seed={r.seed} ink={ink} animate={false} underline={r.underline} />
          </div>
        ))}
      </div>
      <div style={{ position: 'sticky', bottom: 0, height: 0 }}>
        <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: g.H, pointerEvents: 'none' }}>
          <Deck g={g} strikeX={(g.W - g.paperW) / 2 + g.marginX + g.cw / 2} hits={0} ret={0} preview={preview} animate={false} moveTransition="none" />
        </div>
      </div>
    </>
  )
}

const typewriter: ThemeDef = {
  id: 'typewriter',
  name: 'Typewriter',
  blurb: 'Struck letter by letter onto paper in a typewriter, with a carriage return for every line.',
  font: "'Courier Prime', 'Courier New', monospace",
  palette: {
    bg: '#1b1916',
    text: INK,
    highlight: RIBBON_RED,
    secondary: 'rgba(32,27,22,0.5)',
    accent: RIBBON_RED,
  },
  keepColors: true,
  artColors: { bg: 'bg' },
  ownBackground: true,
  Component: Typewriter,
}

export default typewriter
