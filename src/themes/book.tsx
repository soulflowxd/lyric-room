import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useReducedMotion } from '../lib/motion'
import { useLyricCursor } from '../lib/clock'
import { useSeekLine, type SeekLineProps } from '../lib/seekLine'
import type { Lyrics, ThemeDef, ThemeProps } from '../lib/types'

/**
 * Book: the song typeset like a printed novel in an open hardcover book. Lyrics flow as
 * justified prose paragraphs, a highlighter marks the word being sung, and the page turns
 * when the singing moves onto the next spread.
 *
 * Pagination: the whole song is laid out once in a hidden CSS multi-column box whose column
 * is exactly one page's text block. Each visible page is a clipped window onto that same
 * flow (translated by N columns), so line breaks, hyphenation and paragraph splits are
 * identical to the measurement and text can never overflow a page.
 *
 * Per-word reading state (sung / current line / highlighted / unsung) is written as a
 * data attribute directly onto the word spans, so a new word never re-renders the pages.
 */

const TOP_BAR = 56
const PAPER = '#f4ecd8'
const DEFAULT_INK = '#2b2118'
const DEFAULT_SOFT = 'rgba(43,33,24,0.45)'
/** Page width / height. */
const PAGE_RATIO = 0.7
const TURN_MS = 700
const TURN_EASE = 'cubic-bezier(0.45, 0.05, 0.2, 1)'

// ---------- text model ----------

type Word = { id: number; text: string; line: number }
type Para = { words: Word[]; first: boolean; afterGap: boolean }
type Model = {
  paras: Para[]
  /** Global id of each line's first word (-1 for gaps). */
  lineFirst: number[]
  /** Number of words before each line (so line's words are lineBase..lineBase+n-1). */
  lineBase: number[]
  total: number
}

function buildModel(lyrics: Lyrics): Model {
  const paras: Para[] = []
  const lineFirst: number[] = []
  const lineBase: number[] = []
  let id = 0
  let cur: Para | null = null
  let linesInPara = 0
  let sawGap = false
  const close = () => {
    if (cur && cur.words.length) paras.push(cur)
    cur = null
    linesInPara = 0
  }
  lyrics.lines.forEach((l, li) => {
    lineBase[li] = id
    const texts = l.gap ? [] : l.words.length ? l.words.map((w) => w.text) : l.text.split(/\s+/).filter(Boolean)
    if (!texts.length) {
      lineFirst[li] = -1
      close()
      if (paras.length) sawGap = true
      return
    }
    lineFirst[li] = id
    if (!cur) {
      cur = { words: [], first: paras.length === 0, afterGap: sawGap }
      sawGap = false
    }
    for (const t of texts) cur.words.push({ id: id++, text: t, line: li })
    if (++linesInPara >= 4) close()
  })
  close()
  return { paras, lineFirst, lineBase, total: id }
}

// ---------- geometry ----------

type Geo = {
  key: string
  single: boolean
  pageW: number
  pageH: number
  fontPx: number
  lineH: number
  mTop: number
  mBottom: number
  mInner: number
  mOuter: number
  textW: number
  textH: number
  gap: number
  /** Stacked page-edge depth (px) and cover margin (px). */
  edge: number
  cover: number
  top: number
}

function geometry(W: number, H: number, preview: boolean, scale: number): Geo {
  const single = !preview && (W < 720 || W < H)
  const top = preview ? 0 : TOP_BAR
  const pad = preview ? 8 : W < 720 ? 16 : 32
  const edge = preview ? 2 : 6
  const cover = preview ? 4 : 16
  const n = single ? 1 : 2
  const avW = W - pad * 2 - (cover + edge) * 2
  const avH = H - top - pad * 2 - (cover + edge) * 2
  const pageH = Math.max(80, Math.floor(Math.min(avH, avW / (n * PAGE_RATIO))))
  const pageW = Math.floor(pageH * PAGE_RATIO)
  const fontPx = Math.max(6, Math.round(pageH * (preview ? 0.062 : single ? 0.027 : 0.029) * scale * 2) / 2)
  const lineH = Math.round(fontPx * 1.5)
  const mTop = Math.round(pageH * 0.1)
  const mBottom = Math.round(pageH * 0.11)
  const mInner = Math.round(pageW * 0.11)
  const mOuter = Math.round(pageW * 0.12)
  const textW = pageW - mInner - mOuter
  const textH = Math.max(1, Math.floor((pageH - mTop - mBottom) / lineH)) * lineH
  const gap = 64
  return {
    key: [single, pageW, pageH, fontPx].join('|'),
    single, pageW, pageH, fontPx, lineH, mTop, mBottom, mInner, mOuter, textW, textH, gap, edge, cover, top,
  }
}

// ---------- styling ----------

const NOISE = `url("data:image/svg+xml,${encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' width='180' height='180'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 0.36 0 0 0 0 0.27 0 0 0 0 0.16 0 0 0 0.11 0'/></filter><rect width='100%' height='100%' filter='url(#n)'/></svg>",
)}")`

/** Hand-drawn highlighter stroke: a slightly skewed, uneven rounded band. */
const strokeImage = (color: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 40' preserveAspectRatio='none'><path d='M6 7 C 24 3, 60 6, 96 2 C 100 3, 100 9, 99 14 C 98 22, 99 29, 97 35 C 70 39, 34 35, 4 38 C 0 37, 0 31, 1 25 C 2 18, 3 11, 6 7 Z' fill='${color}' fill-opacity='0.92'/></svg>`,
  )}")`

const CSS = `
.bk-w { padding: 0 0.1em; margin: 0 -0.1em; color: var(--bk-ink); transition: color 360ms ease;
  background-image: var(--bk-hl); background-repeat: no-repeat; background-position: left 60%; background-size: 0% 88%; }
.bk-w[data-s="u"] { color: var(--bk-soft); }
.bk-w[data-s="l"], .bk-w[data-s="h"] { color: var(--bk-strong); }
.bk-w[data-s="h"] { background-size: 100% 88%; mix-blend-mode: multiply;
  transition: color 200ms ease, background-size 140ms cubic-bezier(0.22, 1, 0.36, 1); }
.bk-still .bk-w { transition: none; }
.bk-drop { float: left; font-size: 4.6em; line-height: 0.8; margin: 0.07em 0.07em 0 -0.03em; color: var(--bk-accent); }
.bk-sc { font-variant-caps: small-caps; letter-spacing: 0.03em; }
@keyframes bk-fwd { from { transform: rotateY(0deg); } to { transform: rotateY(-180deg); } }
@keyframes bk-back { from { transform: rotateY(0deg); } to { transform: rotateY(180deg); } }
@keyframes bk-in { from { transform: rotateY(-180deg); } to { transform: rotateY(0deg); } }
@keyframes bk-darken { 0% { opacity: 0; } 100% { opacity: 0.7; } }
@keyframes bk-lighten { 0% { opacity: 0.7; } 100% { opacity: 0; } }
@keyframes bk-cast { 0% { opacity: 0.55; } 100% { opacity: 0; } }
@keyframes bk-cast-in { 0% { opacity: 0; } 100% { opacity: 0.45; } }
@keyframes bk-fade { from { opacity: 0; } to { opacity: 1; } }
`

type Side = 'left' | 'right'

function paperBackground(side: Side, single: boolean): string {
  // Gutter shadow + page curvature toward the spine, a faint light falloff at the outer edge.
  const spineDir = side === 'left' ? 'to left' : 'to right'
  const outerDir = side === 'left' ? 'to right' : 'to left'
  const s = single ? 0.6 : 1
  return [
    `linear-gradient(${spineDir}, rgba(70,45,20,${0.32 * s}) 0%, rgba(70,45,20,${0.12 * s}) 4%, rgba(70,45,20,0.03) 14%, transparent 30%)`,
    `linear-gradient(${outerDir}, rgba(60,40,20,0.1) 0%, transparent 5%)`,
    `linear-gradient(to bottom, rgba(255,255,255,0.18), transparent 20%, transparent 85%, rgba(60,40,20,0.06))`,
    NOISE,
    PAPER,
  ].join(', ')
}

function edgeShadow(side: Side, depth: number): string {
  const dir = side === 'left' ? -1 : 1
  const out: string[] = []
  for (let i = 1; i <= depth; i++) out.push(`${dir * i}px ${i}px 0 ${i % 2 ? '#e6dbc0' : '#c9ba98'}`)
  return out.join(', ')
}

// ---------- flow + page ----------

/** The whole song as one multi-column flow; `col` picks which page-sized column is shown. */
const Flow = memo(function Flow({
  model,
  g,
  col,
  seek,
  pageOf,
}: {
  model: Model
  g: Geo
  col: number
  seek?: (line: number, tabStop?: boolean) => SeekLineProps
  /** Page of each word id: only words on this page (and only a line's first word) are tab stops. */
  pageOf?: number[]
}) {
  return (
    <div
      lang="en"
      style={{
        width: g.textW,
        height: g.textH,
        columnWidth: g.textW,
        columnGap: g.gap,
        columnFill: 'auto',
        fontSize: g.fontPx,
        lineHeight: `${g.lineH}px`,
        textAlign: 'justify',
        hyphens: 'auto',
        WebkitHyphens: 'auto',
        transform: col ? `translateX(${-col * (g.textW + g.gap)}px)` : undefined,
      }}
    >
      {model.paras.map((p, pi) => (
        <p
          key={pi}
          style={{
            margin: 0,
            marginTop: p.afterGap ? g.lineH : 0,
            textIndent: p.first || p.afterGap ? 0 : '1.4em',
          }}
        >
          {p.words.map((w, wi) => {
            const space = wi < p.words.length - 1 ? ' ' : ''
            if (p.first && wi === 0 && w.text.length) {
              return (
                <span key={w.id}>
                  <span className="bk-w bk-sc" data-w={w.id} {...seek?.(w.line, (pageOf?.[w.id] ?? col) === col)}>
                    <span className="bk-drop" aria-hidden>
                      {w.text[0]}
                    </span>
                    {w.text.slice(1)}
                  </span>
                  {space}
                </span>
              )
            }
            return (
              <span key={w.id}>
                <span
                  className={p.first && wi < 3 ? 'bk-w bk-sc' : 'bk-w'}
                  data-w={w.id}
                  {...seek?.(w.line, p.words[wi - 1]?.line !== w.line && (pageOf?.[w.id] ?? col) === col)}
                >
                  {w.text}
                </span>
                {space}
              </span>
            )
          })}{' '}
        </p>
      ))}
    </div>
  )
})

const Page = memo(function Page({
  index,
  side,
  g,
  model,
  count,
  title,
  artist,
  edges,
  seek,
  pageOf,
}: {
  /** -1 = blank leaf back. */
  index: number
  side: Side
  g: Geo
  model: Model
  count: number
  title: string
  artist: string
  edges: boolean
  seek: (line: number, tabStop?: boolean) => SeekLineProps
  pageOf?: number[]
}) {
  const blank = index < 0 || index >= count
  const left = side === 'left' ? g.mOuter : g.mInner
  const header = index % 2 === 0 ? title : artist
  const small = Math.max(6, g.fontPx * 0.72)
  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        background: paperBackground(side, g.single),
        boxShadow: edges ? edgeShadow(side, g.edge) : undefined,
        borderRadius: side === 'left' ? '4px 0 0 4px' : '0 4px 4px 0',
        overflow: 'hidden',
      }}
    >
      {!blank && (
        <>
          {header && (
            <div
              style={{
                position: 'absolute',
                left,
                width: g.textW,
                top: Math.round(g.mTop * 0.42),
                fontSize: small,
                lineHeight: 1.2,
                textAlign: 'center',
                fontVariantCaps: 'all-small-caps',
                letterSpacing: '0.16em',
                color: 'var(--bk-accent)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {header}
            </div>
          )}
          <div style={{ position: 'absolute', top: g.mTop, left, width: g.textW, height: g.textH, overflow: 'hidden' }}>
            <Flow model={model} g={g} col={index} seek={seek} pageOf={pageOf} />
          </div>
          <div
            style={{
              position: 'absolute',
              left,
              width: g.textW,
              bottom: Math.round(g.mBottom * 0.4),
              fontSize: small * 1.1,
              lineHeight: 1,
              textAlign: side === 'left' ? 'left' : 'right',
              fontVariantNumeric: 'oldstyle-nums',
              color: 'var(--bk-accent)',
            }}
          >
            {index + 1}
          </div>
        </>
      )}
    </div>
  )
})

/** A shading overlay whose opacity is animated during a page turn. */
function Shade({ dir, anim }: { dir: string; anim: string }) {
  return (
    <div
      aria-hidden
      style={{
        position: 'absolute',
        inset: 0,
        pointerEvents: 'none',
        background: `linear-gradient(${dir}, rgba(40,25,10,0.55), rgba(40,25,10,0.12) 45%, transparent)`,
        opacity: 0,
        animation: `${anim} ${TURN_MS}ms ${TURN_EASE} forwards`,
      }}
    />
  )
}

// ---------- theme ----------

type Turn = { from: number; to: number }
type Pagination = { key: string; pageOf: number[]; count: number }

function Book({ lyrics, track, palette, font, scale, preview }: ThemeProps) {
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const reduce = useReducedMotion()
  const overlay = palette.bg === 'transparent'
  const seekLine = useSeekLine(lyrics, preview)
  const wrapRef = useRef<HTMLDivElement>(null)
  const bookRef = useRef<HTMLDivElement>(null)
  const measureRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [fontEpoch, setFontEpoch] = useState(0)

  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const read = () => {
      const w = el.clientWidth
      const h = el.clientHeight
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }))
    }
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Re-paginate once web fonts are ready (metrics change when Fraunces swaps in).
  useEffect(() => {
    const fonts = document.fonts
    if (!fonts) return
    let alive = true
    const bump = () => alive && setFontEpoch((e) => e + 1)
    fonts.ready.then(bump)
    fonts.addEventListener('loadingdone', bump)
    return () => {
      alive = false
      fonts.removeEventListener('loadingdone', bump)
    }
  }, [])

  const model = useMemo(() => buildModel(lyrics), [lyrics])
  const g = useMemo(() => (size.w ? geometry(size.w, size.h, !!preview, scale) : null), [size, preview, scale])
  const layoutKey = g ? `${g.key}|${font}|${fontEpoch}` : ''

  const [pag, setPag] = useState<Pagination | null>(null)
  useLayoutEffect(() => {
    const root = measureRef.current
    if (!root || !g) return
    const box = root.getBoundingClientRect()
    const k = box.width / (root.offsetWidth || 1) || 1
    const stride = g.textW + g.gap
    const pageOf: number[] = new Array(model.total).fill(0)
    let max = 0
    root.querySelectorAll<HTMLElement>('[data-w]').forEach((el) => {
      const rects = el.getClientRects()
      if (!rects.length) return
      const colOf = (r: DOMRect) => Math.max(0, Math.floor(((r.left - box.left) / k + 1) / stride))
      const c = colOf(rects[0])
      pageOf[Number(el.dataset.w)] = c
      max = Math.max(max, c, colOf(rects[rects.length - 1]))
    })
    setPag({ key: layoutKey, pageOf, count: max + 1 })
  }, [model, g, layoutKey])

  // ----- reading position -----
  const synced = lyrics.synced
  const line = lineIndex >= 0 ? lyrics.lines[lineIndex] : undefined
  const first = line ? (model.lineFirst[lineIndex] ?? -1) : -1
  let cur = -1 // last word sung so far
  let lineFrom = Infinity
  let hlFrom = -1
  let hlTo = -2
  if (synced && line) {
    if (first < 0) cur = (model.lineBase[lineIndex] ?? 0) - 1
    else {
      lineFrom = first
      cur = first + wordIndex
      const w = line.words[wordIndex]
      if (w) {
        line.words.forEach((x, i) => {
          if (x.start !== w.start) return
          if (hlFrom < 0) hlFrom = first + i
          hlTo = first + i
        })
        cur = Math.max(cur, hlTo)
      }
    }
  }
  const count = pag?.count ?? 1
  const focus = hlFrom >= 0 ? hlFrom : cur
  const page = synced && focus >= 0 ? (pag?.pageOf[focus] ?? 0) : 0
  const single = g?.single ?? false
  const spreads = single ? count : Math.ceil(count / 2)
  const target = Math.min(spreads - 1, single ? page : page >> 1)

  // ----- page turns -----
  const [shown, setShown] = useState(0)
  const [turn, setTurn] = useState<Turn | null>(null)
  const turnRef = useRef<Turn | null>(null)
  const lastKey = useRef(layoutKey)

  const finishTurn = useCallback(() => {
    const t = turnRef.current
    if (!t) return
    turnRef.current = null
    setShown(t.to)
    setTurn(null)
  }, [])

  useEffect(() => {
    if (turn) {
      if (layoutKey !== lastKey.current) finishTurn()
      return
    }
    if (target === shown) {
      lastKey.current = layoutKey
      return
    }
    // Resizes, previews and reduced motion jump straight to the right spread (reduced motion crossfades).
    if (preview || reduce || layoutKey !== lastKey.current) {
      lastKey.current = layoutKey
      setShown(target)
      return
    }
    const t = { from: shown, to: target }
    turnRef.current = t
    setTurn(t)
  }, [target, shown, turn, layoutKey, preview, reduce, finishTurn])

  // Fallback in case animationend never fires (e.g. hidden window throttling animations).
  useEffect(() => {
    if (!turn) return
    const id = window.setTimeout(finishTurn, TURN_MS + 150)
    return () => window.clearTimeout(id)
  }, [turn, finishTurn])

  // ----- per-word reading state, applied straight to the DOM (no page re-render) -----
  useLayoutEffect(() => {
    const root = bookRef.current
    if (!root) return
    root.querySelectorAll<HTMLElement>('[data-w]').forEach((el) => {
      const id = Number(el.dataset.w)
      const s = !synced ? 's' : id >= hlFrom && id <= hlTo ? 'h' : id <= cur ? (id >= lineFrom ? 'l' : 's') : 'u'
      if (el.dataset.s !== s) el.dataset.s = s
    })
  })

  const ink = overlay ? DEFAULT_INK : palette.text
  const soft = overlay ? DEFAULT_SOFT : palette.secondary
  const vars = {
    '--bk-ink': ink,
    '--bk-soft': soft,
    '--bk-strong': `color-mix(in srgb, ${ink} 78%, black)`,
    '--bk-accent': palette.accent,
    '--bk-hl': strokeImage(palette.highlight),
  } as React.CSSProperties

  const surface = overlay
    ? 'transparent'
    : `radial-gradient(ellipse 75% 70% at 50% 46%, color-mix(in srgb, ${palette.bg} 72%, #6b4a2e) 0%, ${palette.bg} 58%, color-mix(in srgb, ${palette.bg} 55%, black) 100%)`

  const title = track?.title ?? ''
  const artist = track?.artist ?? ''

  let book: React.ReactNode = null
  if (g) {
    const n = single ? 1 : 2
    const pageProps = { g, model, count, title, artist, seek: seekLine, pageOf: pag?.pageOf }
    const slot = (x: number, child: React.ReactNode, key: string) => (
      <div key={key} style={{ position: 'absolute', top: 0, left: x, width: g.pageW, height: g.pageH }}>
        {child}
      </div>
    )
    const base: React.ReactNode[] = []
    let leaf: React.ReactNode = null
    const t = turn && !preview ? turn : null
    const s = Math.min(shown, spreads - 1)

    if (!t) {
      if (single) base.push(slot(0, <Page index={s} side="right" edges {...pageProps} />, `p${s}`))
      else {
        base.push(slot(0, <Page index={2 * s} side="left" edges {...pageProps} />, `p${2 * s}`))
        base.push(slot(g.pageW, <Page index={2 * s + 1} side="right" edges {...pageProps} />, `p${2 * s + 1}`))
      }
    } else {
      const fwd = t.to > t.from
      let leafX = 0
      let origin = 'left center'
      let anim = 'bk-fwd'
      let front: React.ReactNode
      let back: React.ReactNode
      let frontShade = 'to right'
      let backShade = 'to left'
      if (single) {
        const under = fwd ? t.to : t.from
        base.push(
          slot(
            0,
            <>
              <Page index={under} side="right" edges {...pageProps} />
              <Shade dir="to right" anim={fwd ? 'bk-cast' : 'bk-cast-in'} />
            </>,
            `p${under}`,
          ),
        )
        anim = fwd ? 'bk-fwd' : 'bk-in'
        front = <Page index={fwd ? t.from : t.to} side="right" edges={false} {...pageProps} />
        back = <Page index={-1} side="left" edges={false} {...pageProps} />
      } else if (fwd) {
        base.push(slot(0, <Page index={2 * t.from} side="left" edges {...pageProps} />, `p${2 * t.from}`))
        base.push(
          slot(
            g.pageW,
            <>
              <Page index={2 * t.to + 1} side="right" edges {...pageProps} />
              <Shade dir="to right" anim="bk-cast" />
            </>,
            `p${2 * t.to + 1}`,
          ),
        )
        leafX = g.pageW
        front = <Page index={2 * t.from + 1} side="right" edges={false} {...pageProps} />
        back = <Page index={2 * t.to} side="left" edges={false} {...pageProps} />
      } else {
        base.push(
          slot(
            0,
            <>
              <Page index={2 * t.to} side="left" edges {...pageProps} />
              <Shade dir="to left" anim="bk-cast" />
            </>,
            `p${2 * t.to}`,
          ),
        )
        base.push(slot(g.pageW, <Page index={2 * t.from + 1} side="right" edges {...pageProps} />, `p${2 * t.from + 1}`))
        origin = 'right center'
        anim = 'bk-back'
        frontShade = 'to left'
        backShade = 'to right'
        front = <Page index={2 * t.from} side="left" edges={false} {...pageProps} />
        back = <Page index={2 * t.to + 1} side="right" edges={false} {...pageProps} />
      }
      const face: React.CSSProperties = { position: 'absolute', inset: 0, backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden' }
      leaf = (
        <div
          key={`leaf${t.from}-${t.to}`}
          onAnimationEnd={(e) => e.target === e.currentTarget && finishTurn()}
          style={{
            position: 'absolute',
            top: 0,
            left: leafX,
            width: g.pageW,
            height: g.pageH,
            transformStyle: 'preserve-3d',
            transformOrigin: origin,
            animation: `${anim} ${TURN_MS}ms ${TURN_EASE} forwards`,
            zIndex: 2,
          }}
        >
          <div style={face}>
            {front}
            <Shade dir={frontShade} anim={anim === 'bk-in' ? 'bk-lighten' : 'bk-darken'} />
          </div>
          <div style={{ ...face, transform: 'rotateY(180deg)' }}>
            {back}
            <Shade dir={backShade} anim={anim === 'bk-in' ? 'bk-darken' : 'bk-lighten'} />
          </div>
        </div>
      )
    }

    const coverPad = g.cover + g.edge
    book = (
      <div
        ref={bookRef}
        style={{ position: 'relative', width: n * g.pageW, height: g.pageH, perspective: g.pageW * 4 }}
      >
        {/* Hardcover board behind the page block. */}
        <div
          aria-hidden
          style={{
            position: 'absolute',
            top: -Math.round(coverPad * 0.6),
            bottom: -coverPad,
            left: -coverPad,
            right: -coverPad,
            borderRadius: preview ? 4 : 8,
            background: single
              ? `linear-gradient(to right, color-mix(in srgb, ${palette.accent} 40%, black), color-mix(in srgb, ${palette.accent} 70%, black) 4%, color-mix(in srgb, ${palette.accent} 55%, black))`
              : `linear-gradient(to right, color-mix(in srgb, ${palette.accent} 55%, black), color-mix(in srgb, ${palette.accent} 70%, black) 48%, color-mix(in srgb, ${palette.accent} 40%, black) 50%, color-mix(in srgb, ${palette.accent} 70%, black) 52%, color-mix(in srgb, ${palette.accent} 55%, black))`,
            boxShadow: preview
              ? '0 8px 16px rgba(0,0,0,0.45)'
              : '0 40px 80px rgba(0,0,0,0.55), 0 16px 32px rgba(0,0,0,0.35), inset 0 1px 0 rgba(255,255,255,0.12)',
          }}
        />
        <div
          key={reduce && !preview ? `s${shown}` : 'book'}
          style={{ position: 'absolute', inset: 0, animation: reduce && !preview ? 'bk-fade 280ms ease both' : undefined }}
        >
          {base}
        </div>
        {leaf}
        {/* Spine crease between the two pages. */}
        {!single && (
          <div
            aria-hidden
            style={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: g.pageW - 1,
              width: 2,
              background: 'rgba(60,40,20,0.25)',
              zIndex: 1,
              pointerEvents: 'none',
            }}
          />
        )}
      </div>
    )
  }

  return (
    <div
      ref={wrapRef}
      className={`bk-root${preview || reduce ? ' bk-still' : ''}`}
      style={{ position: 'absolute', inset: 0, overflow: 'hidden', background: surface, fontFamily: font, ...vars }}
    >
      <style>{CSS}</style>
      {g && (
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: g.top,
            bottom: 0,
            display: 'grid',
            placeItems: 'center',
          }}
        >
          {book}
        </div>
      )}
      {/* Hidden measuring copy of the flow (same geometry), used for pagination only. */}
      {g && (
        <div
          ref={measureRef}
          aria-hidden
          style={{ position: 'absolute', left: 0, top: 0, width: g.textW, height: g.textH, visibility: 'hidden', pointerEvents: 'none' }}
        >
          <Flow model={model} g={g} col={0} />
        </div>
      )}
    </div>
  )
}

const book: ThemeDef = {
  id: 'book',
  name: 'Book',
  blurb: 'The song typeset in an open book, with a highlighter on the word being sung and real page turns.',
  font: 'Fraunces',
  palette: {
    bg: '#1b1410',
    text: '#2b2118',
    highlight: '#ffe066',
    secondary: 'rgba(43,33,24,0.45)',
    accent: '#8a5a2b',
  },
  keepColors: true,
  artColors: { bg: 'bg', highlight: 'vibrant', accent: 'ink' },
  ownBackground: true,
  Component: Book,
}

export default book

