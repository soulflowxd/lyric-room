import { useReducedMotion } from '../lib/motion'
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLyricCursor } from '../lib/clock'
import { useSeekLine, type SeekLineProps } from '../lib/seekLine'
import type { Line, Lyrics, Palette, ThemeDef, ThemeProps, Track } from '../lib/types'

/**
 * Split-Flap: an airport departures board. The current lyric line flips onto rows of mechanical
 * split-flap tiles (each tile rolls through a few letters with a real top/bottom fold), in a
 * cascade from the top left. Older lines move up to the rows above, like departures.
 */

/** Drum order of a real flap unit: a tile rolls forward through these to reach its letter. */
const DRUM = " ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,'!?-&:"
/** Tile width / height. */
const ASPECT = 0.7
/** One flap fold (top half falls, then the bottom half lands), in ms. */
const FLIP_MS = 130
const MAX_ROWS = 14

const TILE_TOP = 'linear-gradient(180deg, #2a2a2e 0%, #222226 100%)'
const TILE_BOTTOM = 'linear-gradient(180deg, #1c1c1f 0%, #18181b 100%)'

const KEYFRAMES = `
@keyframes flap-fall { from { transform: rotateX(0deg) } to { transform: rotateX(-90deg) } }
@keyframes flap-land { from { transform: rotateX(90deg) } to { transform: rotateX(0deg) } }
@keyframes flap-shade-in { from { opacity: 0 } to { opacity: 0.55 } }
@keyframes flap-shade-out { from { opacity: 0.55 } to { opacity: 0 } }
@keyframes flap-blink { 0%, 100% { opacity: 1 } 50% { opacity: 0.35 } }
`

/** Small deterministic hash so the cascade jitter and roll length are stable per tile. */
const hash = (a: number, b: number) => {
  let h = (a * 374761393 + b * 668265263) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** The letters a tile shows on its way from `from` to `to`: the last few drum steps before `to`. */
function rollTo(from: string, to: string, seed: number): string[] {
  // Blanking a tile is one clean flap, not a roll through punctuation.
  if (to === ' ') return [' ']
  const steps = 1 + Math.floor(seed * 3) // 1..3 intermediate letters
  const ti = DRUM.indexOf(to)
  const out: string[] = []
  for (let k = steps; k >= 1; k--) {
    const c = ti >= 0 ? DRUM[(ti - k + DRUM.length) % DRUM.length] : DRUM[1 + Math.floor(((seed * 97 + k * 13) % 1) * 26)]
    if (c !== from) out.push(c)
  }
  out.push(to)
  return out
}

// ---------- tile ----------

function Half({ ch, top, h, extra }: { ch: string; top: boolean; h: number; extra?: React.CSSProperties }) {
  return (
    <div
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        top: top ? 0 : '50%',
        height: '50%',
        overflow: 'hidden',
        background: top ? TILE_TOP : TILE_BOTTOM,
        borderRadius: top ? '0.09em 0.09em 0 0' : '0 0 0.09em 0.09em',
        transformOrigin: top ? '50% 100%' : '50% 0%',
        backfaceVisibility: 'hidden',
        ...extra,
      }}
    >
      <span
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          top: top ? 0 : '-100%',
          height: '200%',
          lineHeight: `${h}px`,
          textAlign: 'center',
        }}
      >
        {ch === ' ' ? ' ' : ch}
      </span>
    </div>
  )
}

type TileProps = {
  ch: string
  w: number
  h: number
  color: string
  /** Cascade delay before this tile starts rolling, ms. */
  delay: number
  seed: number
  animate: boolean
}

const Tile = memo(function Tile({ ch, w, h, color, delay, seed, animate }: TileProps) {
  // `cur` is the letter showing, `prev` the one the falling flap still carries; `n` restarts the fold.
  const [s, setS] = useState({ cur: ch, prev: ch, n: 0 })
  const shown = useRef(ch)

  useEffect(() => {
    if (shown.current === ch) return
    if (!animate) {
      // Static tiles render `ch` directly; just remember it for when animation turns back on.
      shown.current = ch
      return
    }
    const seq = rollTo(shown.current, ch, seed)
    // Time-based, so a throttled (background) window catches up and still lands on the letter.
    const t0 = performance.now() + delay
    let timer = 0
    const step = () => {
      const k = Math.max(0, Math.min(seq.length - 1, Math.floor((performance.now() - t0) / FLIP_MS)))
      const next = seq[k]
      const from = shown.current
      if (next !== from) {
        shown.current = next
        setS((p) => ({ cur: next, prev: from, n: p.n + 1 }))
      }
      if (k < seq.length - 1) timer = window.setTimeout(step, Math.max(0, t0 + (k + 1) * FLIP_MS - performance.now()))
      // Settle once the last fold is done: drop the flaps (also if CSS animations never ran).
      else timer = window.setTimeout(() => setS((p) => (p.prev === p.cur ? p : { ...p, prev: p.cur })), FLIP_MS + 20)
    }
    timer = window.setTimeout(step, delay)
    return () => clearTimeout(timer)
  }, [ch, animate, delay, seed])

  const half = FLIP_MS / 2
  const flipping = animate && s.n > 0 && s.prev !== s.cur
  const cur = animate ? s.cur : ch
  return (
    <div
      style={{
        position: 'relative',
        width: w,
        height: h,
        flexShrink: 0,
        fontSize: h * 0.76,
        color,
        perspective: h * 4,
        borderRadius: '0.09em',
        boxShadow: '0 0.06em 0.1em rgba(0,0,0,0.7), inset 0 1px 0 rgba(255,255,255,0.06)',
        transition: 'color 180ms ease',
      }}
    >
      {/* Static halves: the new letter's top, and the old letter's bottom until the flap lands on it. */}
      <Half ch={cur} top h={h} />
      <Half ch={flipping ? s.prev : cur} top={false} h={h} />
      {flipping && (
        <>
          <Half
            key={`t${s.n}`}
            ch={s.prev}
            top
            h={h}
            extra={{ animation: `flap-fall ${half}ms ease-in both`, zIndex: 2 }}
          />
          <Half
            key={`b${s.n}`}
            ch={s.cur}
            top={false}
            h={h}
            extra={{ animation: `flap-land ${half}ms ease-out ${half}ms both`, zIndex: 2 }}
          />
          {/* Shadow the falling flap casts on the lower half. */}
          <div
            key={`s${s.n}`}
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              top: '50%',
              height: '50%',
              background: '#000',
              borderRadius: '0 0 0.09em 0.09em',
              animation: `flap-shade-in ${half}ms ease-in both, flap-shade-out ${half}ms ease-out ${half}ms forwards`,
              zIndex: 1,
              pointerEvents: 'none',
            }}
          />
        </>
      )}
      {/* Hinge: the split line plus two little pins at the edges. */}
      <div style={{ position: 'absolute', left: 0, right: 0, top: '50%', height: Math.max(1, h * 0.025), transform: 'translateY(-50%)', background: 'rgba(0,0,0,0.85)', zIndex: 3 }} />
      {[0, 1].map((k) => (
        <div
          key={k}
          style={{
            position: 'absolute',
            top: '50%',
            [k ? 'right' : 'left']: -1,
            width: Math.max(2, w * 0.07),
            height: Math.max(2, h * 0.1),
            transform: 'translateY(-50%)',
            borderRadius: 0,
            background: '#3a3a3f',
            zIndex: 4,
          }}
        />
      ))}
    </div>
  )
})

// ---------- board model ----------

type Cell = { ch: string; word: number }
type Row = { cells: Cell[]; block: number; first: boolean }
type Block = { key: number; rows: Cell[][]; kind: 'now' | 'past' | 'intro' | 'gap'; time: string }

/** Word-wraps a line into rows of `cols` cells, remembering which word each letter belongs to. */
function wrap(words: string[], cols: number): Cell[][] {
  const rows: Cell[][] = []
  let row: Cell[] = []
  const push = () => {
    if (row.length) rows.push(row)
    row = []
  }
  words.forEach((raw, wi) => {
    let w = raw.toUpperCase()
    if (!w) return
    if (row.length && row.length + 1 + w.length > cols) push()
    // Words longer than a whole row are hard-broken.
    // Work in code points so emoji aren't split into broken halves.
    while ([...w].length > cols) {
      push()
      const cps = [...w]
      rows.push(cps.slice(0, cols).map((ch) => ({ ch, word: wi })))
      w = cps.slice(cols).join('')
    }
    if (row.length) row.push({ ch: ' ', word: -1 })
    for (const ch of w) row.push({ ch, word: wi })
  })
  push()
  return rows.length ? rows : [[]]
}

const fmtTime = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

const lineWords = (l: Line) => (l.words.length ? l.words.map((w) => w.text) : l.text.split(/\s+/))

/** Newest block first: the current line (or intro / interlude), then the lines before it. */
function blocks(lyrics: Lyrics, track: Track | null, lineIndex: number, cols: number, rows: number): Block[] {
  const out: Block[] = []
  let used = 0
  const cur = lyrics.lines[lineIndex]
  if (lineIndex < 0) {
    const title = wrap((track?.title ?? 'Lyric Room').split(/\s+/), cols)
    const artist = track?.artist ? wrap(track.artist.split(/\s+/), cols) : []
    out.push({ key: -1, rows: [...title, ...artist], kind: 'intro', time: 'BOARDING' })
  } else if (!cur || cur.gap || !cur.text.trim()) {
    out.push({ key: lineIndex, rows: wrap(['•', '•', '•'], cols), kind: 'gap', time: fmtTime(cur?.start ?? 0) })
  } else {
    out.push({ key: lineIndex, rows: wrap(lineWords(cur), cols), kind: 'now', time: fmtTime(cur.start) })
  }
  used += out[0].rows.length
  for (let i = lineIndex - 1; i >= 0 && used < rows; i--) {
    const l = lyrics.lines[i]
    if (l.gap || !l.text.trim()) continue
    const r = wrap(lineWords(l), cols)
    out.push({ key: i, rows: r, kind: 'past', time: fmtTime(l.start) })
    used += r.length
  }
  return out
}

/** Board rows top → bottom: oldest lines at the top, the current line on the bottom rows. */
function layoutRows(bl: Block[], rows: number): (Row | null)[] {
  const flat: Row[] = []
  for (let b = bl.length - 1; b >= 0; b--) bl[b].rows.forEach((cells, k) => flat.push({ cells, block: b, first: k === 0 }))
  const shown = flat.slice(-rows)
  // If the current line alone is taller than the board, keep its first rows.
  if (bl[0].rows.length > rows) return bl[0].rows.slice(0, rows).map((cells, k) => ({ cells, block: 0, first: k === 0 }))
  return [...Array<null>(rows - shown.length).fill(null), ...shown]
}

// ---------- sizing ----------

function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setSize((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, size] as const
}

type Geometry = { cols: number; rows: number; tw: number; th: number; gap: number; gutter: number }

/**
 * Picks the column count that gives the biggest tiles while the song's longest line (wrapped
 * across rows) plus a few older lines still fit; tiles then shrink so the board never leaves the window.
 */
function geometry(W: number, H: number, longest: number, scale: number, preview: boolean): Geometry {
  const gutterOn = !preview && W >= 600
  let gutter = gutterOn ? Math.min(120, W * 0.12) : 0
  const avail = W - gutter
  const s = Math.min(1.6, Math.max(0.6, scale))
  const hi = Math.max(12, Math.min(preview ? 18 : 34, longest))
  let cols = hi
  let pitch = 0
  for (let c = preview ? 10 : 12; c <= hi; c++) {
    // Word wrap wastes some cells: allow ~15% slack per row.
    const lineRows = Math.ceil((longest * 1.15) / c)
    const minRows = preview ? Math.max(3, lineRows + 1) : lineRows + 3
    const p = Math.min(avail / c, (H / minRows) * ASPECT)
    if (p > pitch + 0.5) {
      pitch = p
      cols = c
    }
  }
  // The user's size setting trades tile size for columns.
  if (s !== 1) {
    cols = Math.max(preview ? 10 : 12, Math.min(hi, Math.round(cols / s)))
    // Never so big that the longest line no longer fits on the board.
    const lineRows = Math.ceil((longest * 1.15) / cols)
    pitch = Math.min(avail / cols, pitch * s, (H / (lineRows + 1)) * ASPECT)
  }
  const gap = Math.max(1, Math.round(pitch * 0.08))
  const tw = Math.max(4, Math.floor(pitch - gap))
  const th = Math.floor(tw / ASPECT)
  const rows = Math.max(1, Math.min(preview ? 4 : MAX_ROWS, Math.floor((H + gap) / (th + gap))))
  if (gutterOn) gutter = Math.min(gutter, Math.max(64, th * 2.4))
  return { cols, rows, tw, th, gap, gutter }
}

// ---------- header ----------

function useClockTime() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 10_000)
    return () => clearInterval(id)
  }, [])
  return now
}

function Header({ track, palette, size, preview }: { track: Track | null; palette: Palette; size: number; preview: boolean }) {
  const now = useClockTime()
  const time = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '1em',
        fontSize: size,
        lineHeight: 1.2,
        letterSpacing: '0.14em',
        textTransform: 'uppercase',
        color: palette.secondary,
        paddingBottom: '0.5em',
        borderBottom: `1px solid color-mix(in srgb, ${palette.highlight} 45%, transparent)`,
        marginBottom: '0.75em',
        whiteSpace: 'nowrap',
      }}
    >
      <span style={{ display: 'flex', alignItems: 'center', gap: '0.5em', color: palette.highlight, fontWeight: 600, flexShrink: 0 }}>
        <svg viewBox="0 0 24 24" aria-hidden style={{ width: '1.2em', height: '1.2em' }}>
          <path fill="currentColor" d="M2.5 19h19v2h-19zM22.07 9.64c-.21-.8-1.04-1.28-1.84-1.06L14.92 10 8 3.57l-1.93.51 4.14 7.17-4.97 1.33-1.97-1.54-1.45.39 2.59 4.49s7.12-1.9 16.57-4.43c.81-.23 1.28-1.05 1.09-1.85z" />
        </svg>
        Departures
      </span>
      {!preview && (
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', textAlign: 'center' }}>
          {track ? `${track.title}${track.artist ? ` · ${track.artist}` : ''}` : 'Lyric Room'}
        </span>
      )}
      <span style={{ marginLeft: preview ? 'auto' : undefined, color: palette.text, fontVariantNumeric: 'tabular-nums', letterSpacing: '0.08em', flexShrink: 0 }}>{time}</span>
    </div>
  )
}

// ---------- theme ----------

function Flap({ lyrics, track, palette, font, scale, preview = false, overlay: overlayProp }: ThemeProps) {
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const seekLine = useSeekLine(lyrics, preview)
  const reduce = !!useReducedMotion()
  const overlay = !!overlayProp || palette.bg === 'transparent'
  const [areaRef, { w: W, h: H }] = useSize<HTMLDivElement>()
  const animate = !reduce && !preview

  // Longest sung line in the song (capped), so the column count stays put for the whole track.
  let longest = 12
  for (const l of lyrics.lines) if (!l.gap) longest = Math.max(longest, Math.min(48, l.text.trim().length))

  const g = W > 0 && H > 0 ? geometry(W, H, longest, scale, preview) : null
  const head = preview ? 9 : Math.max(11, Math.min(15, (g?.th ?? 30) * 0.32)) * Math.min(1.3, scale)

  const plain = !lyrics.synced
  const bl = g && !plain ? blocks(lyrics, track, lineIndex, g.cols, g.rows) : []
  const boardRows = g && !plain ? layoutRows(bl, g.rows) : []

  const colorFor = (row: Row | null, cell: Cell | undefined) => {
    if (!row || !cell) return palette.text
    const b = bl[row.block]
    if (b.kind === 'past') return `color-mix(in srgb, ${palette.text} 55%, transparent)`
    if (b.kind === 'intro') return row.first ? palette.highlight : palette.text
    if (b.kind === 'gap') return palette.highlight
    if (cell.word === wordIndex && wordIndex >= 0) return palette.highlight
    if (cell.word > wordIndex) return `color-mix(in srgb, ${palette.text} 72%, transparent)`
    return palette.text
  }

  const board = g && !plain && (
    <div style={{ display: 'flex', flexDirection: 'column', gap: g.gap }}>
      {boardRows.map((row, r) => {
        const b = row ? bl[row.block] : null
        const live = b && b.kind !== 'past'
        // Earlier lines seek on click; a wrapped line's continuation rows skip the Tab order.
        const seek: SeekLineProps = b?.kind === 'past' ? seekLine(b.key, !!row?.first) : {}
        return (
          <div key={r} {...seek} style={{ display: 'flex', alignItems: 'center', gap: g.gap }}>
            {g.gutter > 0 && (
              <div
                style={{
                  width: g.gutter - g.gap,
                  flexShrink: 0,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.6em',
                  fontSize: head,
                  letterSpacing: '0.1em',
                  fontVariantNumeric: 'tabular-nums',
                  color: live ? palette.highlight : palette.secondary,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                }}
              >
                {row?.first && (
                  <>
                    <span
                      style={{
                        width: '0.6em',
                        height: '0.6em',
                        borderRadius: '50%',
                        flexShrink: 0,
                        background: live ? palette.highlight : '#3a3a3f',
                        boxShadow: live ? `0 0 0.6em ${palette.highlight}` : 'none',
                        animation: live && animate ? 'flap-blink 1.6s ease-in-out infinite' : undefined,
                      }}
                    />
                    <span>{b!.time}</span>
                  </>
                )}
              </div>
            )}
            {Array.from({ length: g.cols }, (_, c) => {
              const cell = row?.cells[c]
              return (
                <Tile
                  key={c}
                  ch={cell?.ch ?? ' '}
                  w={g.tw}
                  h={g.th}
                  color={colorFor(row, cell)}
                  delay={c * 18 + r * 34 + hash(r, c) * 40}
                  seed={hash(c, r + 7)}
                  animate={animate}
                />
              )
            })}
          </div>
        )
      })}
    </div>
  )

  // Unsynced lyrics: the whole song on static tiles, in a scrolling board.
  const plainBoard =
    g && plain ? (
      <div style={{ display: 'flex', flexDirection: 'column', gap: g.gap }}>
        {lyrics.lines.flatMap((l, li) =>
          l.gap || !l.text.trim()
            ? []
            : wrap(lineWords(l), g.cols).map((cells, k) => (
                <div key={`${li}-${k}`} style={{ display: 'flex', gap: g.gap, paddingLeft: g.gutter }}>
                  {Array.from({ length: g.cols }, (_, c) => (
                    <Tile key={c} ch={cells[c]?.ch ?? ' '} w={g.tw} h={g.th} color={palette.text} delay={0} seed={0} animate={false} />
                  ))}
                </div>
              )),
        )}
      </div>
    ) : null

  const padX = preview ? 8 : 'max(24px, 4cqw)'
  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', containerType: 'size' }}>
      <style>{KEYFRAMES}</style>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: overlay ? 'transparent' : `radial-gradient(120% 90% at 50% 0%, #1d1c1a 0%, ${palette.bg} 70%)`,
          fontFamily: font,
          fontWeight: 600,
          color: palette.text,
          display: 'flex',
          flexDirection: 'column',
          padding: preview ? '8px' : `calc(var(--top-bar, 56px) + 2cqh) ${padX} max(24px, 4cqh)`,
          boxSizing: 'border-box',
        }}
      >
        <div
          style={{
            position: 'relative',
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            padding: preview ? 6 : 'max(16px, 2cqmin)',
            borderRadius: preview ? 8 : 16,
            background: overlay ? 'rgba(10,10,12,0.72)' : 'linear-gradient(180deg, #121214 0%, #0b0b0d 100%)',
            boxShadow: overlay
              ? 'none'
              : '0 2cqh 6cqh rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.05), inset 0 0 0 1px rgba(255,255,255,0.04)',
          }}
        >
          <Header track={track} palette={palette} size={head} preview={preview} />
          {/* The board is sized from this area, so it never leaves the window. */}
          <div
            ref={areaRef}
            style={{
              position: 'relative',
              flex: 1,
              minHeight: 0,
              display: 'flex',
              alignItems: plain ? 'flex-start' : 'center',
              justifyContent: 'center',
              overflowY: plain ? 'auto' : 'hidden',
              overflowX: 'hidden',
            }}
          >
            {board}
            {plainBoard}
          </div>
        </div>
      </div>
    </div>
  )
}

const flap: ThemeDef = {
  id: 'flap',
  name: 'Split-Flap',
  blurb: 'An airport departures board: every lyric line clatters in on mechanical split-flap tiles.',
  font: "'Oswald Variable', 'Archivo Black', system-ui, sans-serif",
  keepColors: true,
  artColors: { bg: 'bg', highlight: 'vibrant' },
  ownBackground: true,
  palette: {
    bg: '#0a0a0b',
    text: '#f2ead3',
    highlight: '#ffc531',
    secondary: 'rgba(242,234,211,0.5)',
    accent: '#2b2b30',
  },
  Component: Flap,
}

export default flap
