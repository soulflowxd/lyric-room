import { animate as animateValue, motion, useMotionValue, useReducedMotion } from '../lib/motion'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useClock, useLyricCursor } from '../lib/clock'
import { useSeekLine, type SeekLineProps } from '../lib/seekLine'
import type { Line, Lyrics, ThemeDef, ThemeProps, Track } from '../lib/types'

/**
 * Receipt: a thermal till receipt. The song is the shop (title as the store name, artist as the
 * address), each sung line prints as an item with its song time in the price column, and the
 * strip feeds up as new items print. When the song ends it prints the total, a thank-you and a
 * barcode made from the track id. The paper is drawn with CSS only: gradients for the grain,
 * a mask for the torn zig-zag ends.
 */

/** Faded thermal ink: a warm dark grey, never pure black. */
const INK = '#3a3835'
/** Base paper tone; the palette's accent tints it very slightly. */
const PAPER = '#f4f1ea'
/** How many items stay mounted on a synced receipt (older ones have fed off the top). */
const KEEP = 40
/** Width of one zig-zag tooth and its depth. */
const TOOTH = '0.75em'
const TOOTH_DEPTH = '0.375em'

/** Torn ends, top and bottom: two rows of triangles unioned with a solid middle. */
const TORN_MASK = [
  `conic-gradient(from 135deg at top, #0000, #000 1deg 89deg, #0000 90deg) top / ${TOOTH} 51% repeat-x`,
  `conic-gradient(from -45deg at bottom, #0000, #000 1deg 89deg, #0000 90deg) bottom / ${TOOTH} 51% repeat-x`,
].join(', ')
const TORN: CSSProperties = { WebkitMask: TORN_MASK, mask: TORN_MASK }

/**
 * Paper grain from gradients only: three dot grids with unrelated periods read as random speckle,
 * two soft blotches give uneven tone, and the long edges darken a touch like a curling strip.
 */
const GRAIN = [
  'radial-gradient(circle at 30% 40%, rgba(70,58,44,0.09) 0 0.5px, transparent 1px) 0 0 / 5px 5px',
  'radial-gradient(circle at 70% 20%, rgba(255,255,255,0.55) 0 0.5px, transparent 1px) 0 0 / 7px 7px',
  'radial-gradient(circle at 50% 80%, rgba(70,58,44,0.06) 0 0.6px, transparent 1.2px) 0 0 / 11px 13px',
  'radial-gradient(60% 40% at 25% 30%, rgba(130,108,76,0.07), transparent) 0 0 / 16em 24em',
  'radial-gradient(50% 35% at 75% 70%, rgba(130,108,76,0.05), transparent) 0 0 / 16em 24em',
  'linear-gradient(90deg, rgba(0,0,0,0.07), transparent 6%, transparent 94%, rgba(0,0,0,0.08))',
].join(', ')

/** Print-head banding: faint light lines across the ink so it reads slightly faded. */
const BANDING = 'repeating-linear-gradient(0deg, transparent 0 3px, rgba(244,241,234,0.14) 3px 4px)'

function useClockTime() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 15_000)
    return () => clearInterval(id)
  }, [])
  return now
}

const fmtTime = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** A stable 32-bit hash of the track id (FNV-1a). */
const hash = (id: string | undefined) => {
  let h = 2166136261
  for (const c of id ?? 'lyric-room') h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0
  return h
}

const isSung = (l: Line) => !l.gap && !!l.text.trim()

/** A printed separator row, made of characters like a real till prints it. */
const Rule = ({ char = '-' }: { char?: string }) => (
  <div aria-hidden style={{ overflow: 'hidden', whiteSpace: 'nowrap', opacity: 0.75, margin: '0.25em 0', letterSpacing: char === '-' ? '0.05em' : 0 }}>
    {char.repeat(80)}
  </div>
)

const Row = ({ left, right, style }: { left: ReactNode; right: ReactNode; style?: CSSProperties }) => (
  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1em', ...style }}>
    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{left}</span>
    <span style={{ flexShrink: 0 }}>{right}</span>
  </div>
)

/** A deterministic barcode for the track: alternating bars and spaces of 1–4 units. */
function Barcode({ seed }: { seed: string }) {
  const bars = useMemo(() => {
    let h = hash(seed)
    const out: number[] = []
    for (let i = 0; i < 52; i++) {
      h = Math.imul(h ^ (h >>> 15) ^ i, 2246822519) >>> 0
      out.push(1 + (h % 4))
    }
    return out
  }, [seed])
  // Quiet zone, then the guard bars, then the data bars, then guard bars again.
  const units = [1, 1, 1, ...bars, 1, 1, 1]
  let x = 0
  const rects = units.map((w, i) => {
    const r = i % 2 === 0 ? <rect key={i} x={x} y={0} width={w} height={40} /> : null
    x += w
    return r
  })
  return (
    <svg
      viewBox={`0 0 ${x} 40`}
      preserveAspectRatio="none"
      shapeRendering="crispEdges"
      aria-hidden
      style={{ display: 'block', width: '78%', height: '3em', margin: '0.5em auto 0.25em', fill: INK }}
    >
      {rects}
    </svg>
  )
}

function Header({ track, accent, date, plain }: { track: Track | null; accent: string; date: Date; plain: boolean }) {
  const d = date.toLocaleDateString([], { year: 'numeric', month: '2-digit', day: '2-digit' })
  const t = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
  const h = hash(track?.id)
  return (
    <div>
      <div style={{ textAlign: 'center', paddingTop: '1.5em' }}>
        <div aria-hidden style={{ color: accent, letterSpacing: '0.5em', opacity: 0.85 }}>* * * *</div>
        <div
          dir="auto"
          style={{
            fontWeight: 700,
            fontSize: '1.5em',
            letterSpacing: '0.05em',
            lineHeight: 1.1,
            textTransform: 'uppercase',
            overflowWrap: 'anywhere',
            margin: '0.25em 0',
          }}
        >
          {track?.title || 'Untitled'}
        </div>
        {track?.artist && (
          <div dir="auto" style={{ textTransform: 'uppercase', overflowWrap: 'anywhere' }}>
            {track.artist}
          </div>
        )}
        {track?.album && (
          <div dir="auto" style={{ opacity: 0.7, textTransform: 'uppercase', overflowWrap: 'anywhere' }}>
            {track.album}
          </div>
        )}
        <div style={{ opacity: 0.7 }}>TEL {String(h % 900 + 100)}-{String((h >>> 10) % 9000 + 1000)}</div>
      </div>
      <Rule char="=" />
      <Row left={`DATE ${d}`} right={`TIME ${t}`} />
      <Row left={`TRANS #${String(h % 1_000_000).padStart(6, '0')}`} right="REG 01" />
      <Row left="OP: LYRIC ROOM" right={track?.durationMs ? `LEN ${fmtTime(track.durationMs)}` : ''} />
      <Rule />
      <div style={{ display: 'grid', gridTemplateColumns: plain ? '2em 1fr' : '2em 1fr auto', gap: '0 1em', opacity: 0.75 }}>
        <span>QTY</span>
        <span>ITEM</span>
        {!plain && <span>TIME</span>}
      </div>
      <Rule />
    </div>
  )
}

type ItemProps = {
  line: Line
  n: number
  active: boolean
  wordIndex: number
  plain: boolean
  mark: string
  seek: SeekLineProps
}

function Item({ line, n, active, wordIndex, plain, mark, seek }: ItemProps) {
  const cols = plain ? '2em 1fr' : '2em 1fr auto'
  if (!isSung(line)) {
    // Instrumental gap: a quiet dotted row, still in the item grid so the columns line up.
    return (
      <div style={{ display: 'grid', gridTemplateColumns: cols, gap: '0 1em', padding: '0.25em 0', opacity: active ? 0.9 : 0.75 }}>
        <span />
        <span aria-label="Instrumental" style={{ textAlign: 'center', letterSpacing: '0.5em' }}>
          · · ·
        </span>
        {!plain && <span>{fmtTime(line.start)}</span>}
      </div>
    )
  }
  const words = line.words.length ? line.words.map((w) => w.text) : line.text.split(/\s+/)
  return (
    <div {...seek} style={{ display: 'grid', gridTemplateColumns: cols, gap: '0 1em', padding: '0.125em 0', alignItems: 'start' }}>
      <span style={{ opacity: 0.7 }}>{String(n).padStart(2, '0')}</span>
      <span dir="auto" style={{ textTransform: 'uppercase', overflowWrap: 'anywhere', minWidth: 0, unicodeBidi: 'plaintext' }}>
        {words.map((w, i) => {
          const on = active && i === wordIndex
          return (
            <span key={i}>
              <span
                style={{
                  // The word being sung prints inverted, like a highlighted till line.
                  background: on ? mark : 'transparent',
                  color: on ? PAPER : undefined,
                  fontWeight: on ? 700 : undefined,
                  textShadow: on ? 'none' : undefined,
                  position: on ? 'relative' : undefined,
                  zIndex: on ? 3 : undefined,
                  // Not printed yet on this line: faint, like a head running low on heat.
                  opacity: active && i > wordIndex ? 0.4 : 1,
                  padding: '0 0.125em',
                  margin: '0 -0.125em',
                  boxDecorationBreak: 'clone',
                  WebkitBoxDecorationBreak: 'clone',
                  transition: 'opacity 160ms ease',
                }}
              >
                {w}
              </span>
              {i < words.length - 1 ? ' ' : ''}
            </span>
          )
        })}
      </span>
      {!plain && <span style={{ opacity: 0.85 }}>{fmtTime(line.start)}</span>}
    </div>
  )
}

function Footer({ lyrics, track }: { lyrics: Lyrics; track: Track | null }) {
  const sung = lyrics.lines.filter(isSung).length
  const totalMs = track?.durationMs || (lyrics.synced ? lyrics.lines.at(-1)?.end || 0 : 0)
  const total = totalMs ? fmtTime(totalMs) : '--:--'
  const h = hash(track?.id)
  const code = String(h).padStart(10, '0').slice(0, 10)
  return (
    <div>
      <Rule />
      <Row left="ITEMS" right={sung} />
      <Row left="SUBTOTAL" right={total} />
      <Row left="TAX" right="0:00" />
      <Rule char="=" />
      <Row
        left="TOTAL"
        right={total}
        style={{ fontWeight: 700, fontSize: '1.25em', lineHeight: 1.4 }}
      />
      <Rule char="=" />
      <Row left="PAID IN FULL" right={total} />
      <Row left="CHANGE" right="0:00" />
      <div style={{ textAlign: 'center', marginTop: '1em', fontWeight: 700, letterSpacing: '0.05em' }}>THANK YOU FOR LISTENING</div>
      <div style={{ textAlign: 'center', opacity: 0.7 }}>PLEASE COME AGAIN</div>
      <Barcode seed={track?.id ?? 'lyric-room'} />
      <div style={{ textAlign: 'center', letterSpacing: '0.25em', opacity: 0.8 }}>
        {code.slice(0, 1)} {code.slice(1, 6)} {code.slice(6)}
      </div>
      <div style={{ textAlign: 'center', opacity: 0.6, marginTop: '0.5em' }}>* CUSTOMER COPY *</div>
    </div>
  )
}

/** One printed piece of the strip. `id` lets the feed find the same piece across renders. */
const Piece = ({ id, children }: { id: string; children: ReactNode }) => <div data-rc={id}>{children}</div>

/**
 * Paper feed without re-layout: after each change to the printed pieces, find a piece that was
 * there before and see how far it moved up (the strip is bottom-anchored). Jump the whole strip
 * back down by that much, then spring it to rest. Only `transform` animates, so the layer
 * (grain, shadow, text) is painted once per line and just slides on the compositor.
 */
function useFeed(sig: string, enabled: boolean) {
  const y = useMotionValue(0)
  const listRef = useRef<HTMLDivElement>(null)
  /** Each piece's distance from the bottom of the list at the last layout. */
  const last = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const height = list.offsetHeight
    const now = new Map<string, number>()
    for (const el of list.querySelectorAll<HTMLElement>(':scope > [data-rc]')) {
      now.set(el.dataset.rc!, height - el.offsetTop)
    }
    // The last piece present in both layouts is the anchor.
    let shift = 0
    for (const [key, dist] of now) {
      const before = last.current.get(key)
      if (before !== undefined) shift = dist - before
    }
    last.current = now
    // Forward one or a few lines: feed. Seeks back or big jumps: just snap.
    if (enabled && shift > 0 && shift < window.innerHeight * 0.5) {
      y.jump(y.get() + shift)
      animateValue(y, 0, { type: 'spring', stiffness: 260, damping: 32 })
    } else {
      y.jump(0)
    }
  }, [sig, enabled, y])
  return { y, listRef }
}

/** True once the song clock has passed `ms`. Polls a few times a second only while `active`. */
function usePassed(ms: number, active: boolean) {
  const getTime = useClock()
  const [passed, setPassed] = useState(false)
  useEffect(() => {
    if (!active) return
    const check = () => setPassed(getTime() >= ms)
    const id = window.setInterval(check, 250)
    const first = window.setTimeout(check, 0)
    return () => {
      clearInterval(id)
      clearTimeout(first)
      setPassed(false)
    }
  }, [getTime, ms, active])
  return active && passed
}

function Receipt({ lyrics, track, palette, font, scale, preview = false, overlay: overlayProp }: ThemeProps) {
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const reduce = !!useReducedMotion()
  const overlay = !!overlayProp || palette.bg === 'transparent'
  const animate = !reduce && !preview
  const seekLine = useSeekLine(lyrics, preview)
  const date = useClockTime()

  const plain = !lyrics.synced
  const upto = plain ? lyrics.lines.length - 1 : lineIndex
  const items: { line: Line; i: number; n: number }[] = []
  let n = 0
  for (let i = 0; i <= upto && i < lyrics.lines.length; i++) {
    const l = lyrics.lines[i]
    const sung = isSung(l)
    if (sung) n++
    // Collapse runs of instrumental gaps into one printed row.
    if (!sung && items.length && !isSung(items.at(-1)!.line)) continue
    items.push({ line: l, i, n })
  }
  const lastSung = lyrics.lines.findLastIndex(isSung)
  // The footer prints once the last sung line has finished, or close to the end of the track.
  const onLast = !plain && lastSung >= 0 && lineIndex === lastSung
  const lastEnd = lastSung >= 0 ? lyrics.lines[lastSung].end : 0
  const endAt = track?.durationMs ? Math.min(lastEnd, track.durationMs - 3000) : lastEnd
  const lastFinished = usePassed(endAt, onLast)
  const done = plain || (lastSung >= 0 && (lineIndex > lastSung || lastFinished))
  // Unsynced lyrics scroll, so print the whole song; synced receipts keep only the recent tail.
  const shown = plain ? items : items.slice(-KEEP)
  // The current line may be a collapsed gap: the run's first row stands in for it.
  const activeItem = plain ? -1 : (shown.at(-1)?.i ?? -1)
  // Which pieces are printed; the feed re-measures only when this changes.
  const sig = `${shown.map((s) => s.i).join(',')}|${lineIndex < 0 ? 'w' : ''}|${done ? 'f' : ''}`
  const { y, listRef } = useFeed(sig, animate && !plain)

  // Paper tinted a hair toward the palette accent, ink a hair toward the highlight: still paper.
  const paper = `color-mix(in srgb, ${PAPER} 94%, ${palette.accent})`
  const mark = `color-mix(in srgb, ${palette.highlight} 25%, ${INK})`

  // Font: fits ~34 monospace columns on the strip; never wider than the window.
  const fontSize = preview ? '4.4cqw' : `min(3.6cqw, max(11px, ${(2.6 * scale).toFixed(2)}cqh))`
  // Fade the strip out towards the top of the window as it feeds up.
  const fade = 'linear-gradient(180deg, transparent 0, #000 12cqh)'

  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', containerType: 'size' }}>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: overlay
            ? 'transparent'
            : `radial-gradient(110% 80% at 50% 40%, color-mix(in srgb, ${palette.bg} 78%, #4a3c30) 0%, ${palette.bg} 70%, color-mix(in srgb, ${palette.bg} 80%, #000) 100%)`,
          fontFamily: font,
          fontSize,
          lineHeight: 1.4,
          color: INK,
        }}
      >
        {/* Window onto the strip: bottom-anchored, so new items push older ones up and off the top. */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: plain ? 'flex-start' : 'flex-end',
            alignItems: 'center',
            padding: preview ? '4cqh 0 4cqh' : plain ? 'calc(var(--top-bar, 56px) + 2cqh) 0 6cqh' : '0 0 6cqh',
            overflowX: 'hidden',
            overflowY: plain && !preview ? 'auto' : 'hidden',
            scrollbarWidth: 'none',
            WebkitMask: plain || preview ? undefined : fade,
            mask: plain || preview ? undefined : fade,
          }}
        >
          {/* The moving layer: only its transform animates (see useFeed). */}
          <motion.div
            style={{
              position: 'relative',
              flexShrink: 0,
              width: '24em',
              maxWidth: '92cqw',
              y,
              willChange: animate ? 'transform' : undefined,
            }}
          >
            {/* Shadow on its own unmasked layer behind the paper (the paper's mask would clip it).
                Inset by the tooth depth so its straight edge hides behind the torn ends. */}
            {!preview && (
              <div
                aria-hidden
                style={{
                  position: 'absolute',
                  inset: `${TOOTH_DEPTH} 0`,
                  boxShadow: overlay
                    ? '0 0.25em 0.75em rgba(0,0,0,0.6)'
                    : '0 0.5em 1em rgba(0,0,0,0.5), 0 0.125em 0.125em rgba(0,0,0,0.25)',
                }}
              />
            )}
            <div
              style={{
                position: 'relative',
                background: preview ? paper : `${GRAIN}, ${paper}`,
                padding: '0.5em 1.5em 2em',
                textShadow: preview ? undefined : '0 0 0.5px rgba(58,56,53,0.55)',
                ...TORN,
              }}
            >
              {!preview && (
                <div
                  aria-hidden
                  style={{ position: 'absolute', inset: 0, backgroundImage: BANDING, pointerEvents: 'none', zIndex: 2 }}
                />
              )}
              <div ref={listRef} style={{ position: 'relative', opacity: 0.92, paddingTop: TOOTH_DEPTH }}>
                <Piece id="head">
                  <Header track={track} accent={palette.accent} date={date} plain={plain} />
                </Piece>
                {shown.map(({ line, i, n: num }) => (
                  <Piece key={i} id={String(i)}>
                    <Item
                      line={line}
                      n={num}
                      active={i === activeItem}
                      wordIndex={i === lineIndex ? wordIndex : -1}
                      plain={plain}
                      mark={mark}
                      seek={seekLine(i)}
                    />
                  </Piece>
                ))}
                {!plain && lineIndex < 0 && (
                  <Piece id="wait">
                    <div style={{ textAlign: 'center', opacity: 0.75, padding: '0.25em 0', letterSpacing: '0.25em' }}>· · ·</div>
                  </Piece>
                )}
                {done && (
                  <Piece id="foot">
                    <Footer lyrics={lyrics} track={track} />
                  </Piece>
                )}
              </div>
            </div>
          </motion.div>
        </div>
      </div>
    </div>
  )
}

const receipt: ThemeDef = {
  id: 'receipt',
  name: 'Receipt',
  blurb: 'A thermal till receipt: every sung line prints as an item, timed like a price.',
  font: "'Courier Prime', 'Space Mono', ui-monospace, monospace",
  keepColors: true,
  artColors: { bg: 'bg', highlight: 'vibrant', accent: 'ink' },
  ownBackground: true,
  palette: {
    bg: '#17130f',
    text: '#f3efe6',
    highlight: '#211e1a',
    secondary: 'rgba(243,239,230,0.55)',
    accent: '#b8432d',
  },
  Component: Receipt,
}

export default receipt
