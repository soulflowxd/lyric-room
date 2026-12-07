import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from '../lib/motion'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useClock, useLyricCursor, useNow } from '../lib/clock'
import { chatSides as computeSides, rng, songSeed, type Side } from '../lib/chat'
import { useSeekLine, type SeekLineProps } from '../lib/seekLine'
import type { Line, Lyrics, Palette, ThemeDef, ThemeProps } from '../lib/types'

/**
 * Phone-style message thread (dark mode): the song arrives as chat bubbles, with
 * occasional shared-location and payment cards. Generic look — no platform branding.
 */

type Kind = 'text' | 'location' | 'payment'

const RECEIVED_FG = '#ffffff'
const CARD_FOOTER = '#2c2c2e'
const PAY_BG = '#1c1c1e'
const SPRING = { type: 'spring', stiffness: 420, damping: 32 } as const
// Lively mode: a quick send-style pop for new bubbles, and the stack/bubble growth on SPRING.
const POP = { type: 'spring', stiffness: 560, damping: 28 } as const
const WORD_IN = { type: 'spring', duration: 0.32, bounce: 0, delay: 0.04 } as const

// ---------- deterministic helpers ----------

const PLACE =
  /\b(outside|city|home|street|streets|road|block|drive|town|place|here|there|houston|atlanta|new york|london|paris|tokyo|ocean|beach|club|hotel|house|crib)\b/i
const MONEY =
  /(\$|\b(money|cash|pay|paid|bands|racks|dollars?|rich|bag|bank|check|cheque|m's|millions?|thousands?|grand|spend|spent|bought|price|cost)\b)/i

/**
 * Card kind per line, randomised per song (seeded, so a song is stable between plays).
 * Cards are spaced out (at least 3 text messages between them) and a lyric that mentions
 * money or a place is only more *likely* to become a card, never guaranteed.
 */
function computeKinds(lines: Line[]): Kind[] {
  const r = rng(songSeed(lines) ^ 0x9e3779b9)
  const kinds: Kind[] = []
  let sinceCard = 1 + Math.floor(r() * 3) // first card can come early or a bit later
  let lastCard: Kind | null = null
  lines.forEach((l, i) => {
    kinds[i] = 'text'
    if (l.gap) return
    sinceCard++
    if (sinceCard < 4) return
    const money = MONEY.test(l.text)
    const place = PLACE.test(l.text) || /\bLA\b/.test(l.text)
    // Base chance grows the longer it's been since the last card.
    const chance = Math.min(0.45, 0.06 + (sinceCard - 4) * 0.04) + (money || place ? 0.3 : 0)
    if (r() >= chance) return
    let k: Kind
    if (money && !place) k = 'payment'
    else if (place && !money) k = 'location'
    // Otherwise random, leaning away from repeating the previous card type.
    else k = r() < (lastCard === 'payment' ? 0.7 : lastCard === 'location' ? 0.3 : 0.5) ? 'location' : 'payment'
    kinds[i] = k
    lastCard = k
    sinceCard = 0
  })
  return kinds
}

function amountFor(text: string, seed: number): number {
  const m = text.match(/\$?\s?(\d[\d,]*(?:\.\d+)?)\s*(k|m|thousand|million|grand)?\b/i)
  if (m) {
    let v = Number(m[1].replace(/,/g, ''))
    const unit = m[2]?.toLowerCase()
    if (unit === 'k' || unit === 'thousand' || unit === 'grand') v *= 1000
    if (unit === 'm' || unit === 'million') v *= 1_000_000
    if (v > 0 && Number.isFinite(v)) return v
  }
  const options = [5, 12, 20, 25, 35, 40, 50, 60, 75, 100, 150, 200, 250, 420, 500, 800, 1000, 2500]
  return options[Math.floor(rng(seed + 11)() * options.length)]
}

const money = (v: number) => `$${Math.round(v).toLocaleString('en-US')}`

// ---------- hooks ----------

/** Typing indicator visibility; re-renders only when it flips. */
function useTypingVisible(lyrics: Lyrics, lineIndex: number): { show: boolean; next: number } {
  const getTime = useClock()
  let next = lineIndex + 1
  while (next < lyrics.lines.length && lyrics.lines[next].gap) next++
  const [show, setShow] = useState(false)
  useEffect(() => {
    if (!lyrics.synced) return
    const nextLine = lyrics.lines[next]
    const cur = lyrics.lines[lineIndex]
    let raf = 0
    let last: boolean | null = null
    const tick = () => {
      const t = getTime()
      const v = !!nextLine && (lineIndex === -1 || cur?.gap === true || t >= nextLine.start - 700)
      if (v !== last) {
        last = v
        setShow(v)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [getTime, lyrics, lineIndex, next])
  return { show: lyrics.synced && show, next }
}

/** Quick count-up for payment amounts. */
function useCountUp(target: number, run: boolean): number {
  const [v, setV] = useState(run ? 0 : target)
  useEffect(() => {
    if (!run) return
    const t0 = performance.now()
    let raf = 0
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / 700)
      setV(target * (1 - Math.pow(1 - p, 3)))
      if (p < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [target, run])
  return run ? v : target
}

/** Words of the line reached at time t (at least one, so a new bubble is never empty). */
function wordsReached(line: Line, t: number): number {
  let n = 0
  while (n < line.words.length && line.words[n].start <= t) n++
  return Math.max(1, n)
}

/**
 * How many words of the line have been "typed" so far. Ticks per frame while live but
 * re-renders only when the count changes, i.e. once per sung word.
 */
function useTypedCount(line: Line, live: boolean): number {
  const getTime = useClock()
  const total = line.words.length
  const [count, setCount] = useState(() => (live ? wordsReached(line, getTime()) : total))
  useEffect(() => {
    if (!live) return
    let raf = 0
    let last = -1
    const tick = () => {
      const n = wordsReached(line, getTime())
      if (n !== last) {
        last = n
        setCount(n)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [getTime, line, live])
  return live ? count : total
}

// ---------- pieces ----------

/** Words fade from 55% to full as they are sung. Only the live bubble ticks per frame. */
function LiveWords({ line }: { line: Line }) {
  const t = useNow()
  return (
    <>
      {line.words.map((w, i) => (
        <span key={i} style={{ opacity: w.start <= t ? 1 : 0.55, transition: 'opacity 140ms ease-out' }}>
          {w.text}
          {i < line.words.length - 1 ? ' ' : ''}
        </span>
      ))}
    </>
  )
}

function Words({ line, live }: { line: Line; live: boolean }) {
  return live ? <LiveWords line={line} /> : <>{line.text}</>
}

/** The curled bubble tail at the bottom corner. */
function Tail({ side, color }: { side: Side; color: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 12 18"
      style={{
        position: 'absolute',
        bottom: 0,
        [side ? 'right' : 'left']: '-0.32em',
        width: '0.7em',
        height: '1.05em',
        transform: side ? undefined : 'scaleX(-1)',
        overflow: 'visible',
      }}
    >
      <path d="M0 0 C0 9 3 15 12 18 C6 18.4 2 17.2 -3 14.5 L-3 0 Z" fill={color} />
    </svg>
  )
}

/** `small`: a one-row header for thumbnails and the miniplayer (no top bar above it). */
function Header({ title, artUrl, small: preview, transparent }: { title: string; artUrl: string | null; small: boolean; transparent: boolean }) {
  const initials = title
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('')
  const avatar = (
    <div
      style={{
        width: preview ? '1.5em' : '2.75em',
        height: preview ? '1.5em' : '2.75em',
        flexShrink: 0,
        borderRadius: '50%',
        overflow: 'hidden',
        display: 'grid',
        placeItems: 'center',
                fontWeight: 600,
        color: '#fff',
        background: 'linear-gradient(180deg, #a5a5ab, #6e6e75)',
      }}
    >
      {artUrl ? (
        <img src={artUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
      ) : (
        <span style={{ fontSize: '0.5em' }}>{initials || '♪'}</span>
      )}
    </div>
  )
  return (
    <div
      style={{
        flexShrink: 0,
        paddingTop: preview ? '0.25em' : 'calc(var(--top-bar, 56px) + 0.25em)',
        paddingBottom: preview ? '0.25em' : '0.5em',
        display: 'flex',
        flexDirection: preview ? 'row' : 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: preview ? '0.4em' : '0.25em',
        background: transparent ? 'transparent' : '#1e1e20',
        borderBottom: transparent ? 'none' : '1px solid rgba(255,255,255,0.12)',
        textShadow: transparent ? '0 1px 8px rgba(0,0,0,0.7)' : undefined,
        zIndex: 2,
      }}
    >
      {avatar}
      <div
        style={{
          fontSize: preview ? '0.7em' : '0.68em',
          color: '#fff',
          maxWidth: '80%',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {title} <span style={{ opacity: 0.5 }}>›</span>
      </div>
    </div>
  )
}

/** Stylised street map, different for every line. */
function MapArt({ seed, animatePin, reduce }: { seed: number; animatePin: boolean; reduce: boolean }) {
  const r = rng(seed)
  const blocks: { x: number; y: number; w: number; h: number; c: string }[] = []
  for (let gx = 0; gx < 7; gx++)
    for (let gy = 0; gy < 5; gy++)
      blocks.push({
        x: gx * 40 + r() * 6,
        y: gy * 32 + r() * 6,
        w: 30 + r() * 6,
        h: 22 + r() * 6,
        c: r() > 0.85 ? '#d3cdc0' : '#e2ddd2',
      })
  const roads = Array.from({ length: 4 }, () => {
    const vertical = r() > 0.5
    const a = r() * 260
    const b = a + (r() - 0.5) * 120
    return vertical ? `M${a} -10 L${b} 160` : `M-10 ${a * 0.58} L270 ${b * 0.58}`
  })
  const park = { x: 20 + r() * 160, y: 10 + r() * 80, w: 50 + r() * 40, h: 30 + r() * 30 }
  const waterLeft = r() > 0.5
  const major = `M-10 ${40 + r() * 80} C 80 ${r() * 150}, 180 ${r() * 150}, 270 ${40 + r() * 80}`
  return (
    <div style={{ position: 'relative', width: '100%', aspectRatio: '260 / 150', background: '#ebe7df' }}>
      <svg viewBox="0 0 260 150" preserveAspectRatio="xMidYMid slice" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} aria-hidden>
        {blocks.map((b, i) => (
          <rect key={i} x={b.x} y={b.y} width={b.w} height={b.h} rx={3} fill={b.c} />
        ))}
        <rect x={park.x} y={park.y} width={park.w} height={park.h} rx={10} fill="#bfe0a8" />
        <path
          d={waterLeft ? 'M-10 -10 L60 -10 C 40 50, 70 100, 30 160 L-10 160 Z' : 'M270 -10 L200 -10 C 220 50, 190 100, 230 160 L270 160 Z'}
          fill="#a9cdf0"
        />
        {roads.map((d, i) => (
          <path key={i} d={d} stroke="#ffffff" strokeWidth={6} strokeLinecap="round" fill="none" />
        ))}
        <path d={major} stroke="#f4cf63" strokeWidth={8} fill="none" />
        <path d={major} stroke="#fbe7a6" strokeWidth={3} fill="none" />
      </svg>
      {/* Pin */}
      <div style={{ position: 'absolute', left: '50%', top: '50%', width: 0, height: 0 }}>
        <div
          style={{
            position: 'absolute',
            left: '-0.55em',
            top: '-0.12em',
            width: '1.1em',
            height: '0.35em',
            borderRadius: '50%',
            background: 'rgba(0,0,0,0.28)',
            filter: 'blur(2px)',
          }}
        />
        <motion.svg
          viewBox="0 0 24 32"
          aria-hidden
          initial={animatePin ? (reduce ? { opacity: 0 } : { y: -28, opacity: 0 }) : false}
          animate={{ y: 0, opacity: 1 }}
          transition={reduce ? { duration: 0.2 } : { type: 'spring', stiffness: 520, damping: 18, delay: 0.1 }}
          style={{ position: 'absolute', left: '-0.75em', top: '-2em', width: '1.5em', height: '2em', overflow: 'visible' }}
        >
          <path d="M12 0 C5.4 0 0 5.2 0 11.6 C0 20 12 32 12 32 C12 32 24 20 24 11.6 C24 5.2 18.6 0 12 0 Z" fill="#ff453a" />
          <circle cx={12} cy={11.5} r={4.5} fill="#ffffff" />
        </motion.svg>
      </div>
    </div>
  )
}

type Entry = { i: number; line: Line; side: Side; kind: Kind }

// ---------- lively mode ----------

/** Lively mode only: lets a piece glide with the stack instead of jumping when it moves. */
function Slide({ on, children }: { on: boolean; children: ReactNode }) {
  if (!on) return <>{children}</>
  return (
    <motion.div layout="position" transition={SPRING} style={{ display: 'flex', flexDirection: 'column', flexShrink: 0 }}>
      {children}
    </motion.div>
  )
}

/** The bubble tail as its own layout node, so it rides the growing bubble's corner without stretching. */
function LayoutTail({ side, color }: { side: Side; color: string }) {
  return (
    <motion.div
      layout
      transition={SPRING}
      aria-hidden
      style={{ position: 'absolute', bottom: 0, [side ? 'right' : 'left']: '-0.32em', width: '0.7em', height: '1.05em' }}
    >
      <svg
        viewBox="0 0 12 18"
        style={{ display: 'block', width: '100%', height: '100%', overflow: 'visible', transform: side ? undefined : 'scaleX(-1)' }}
      >
        <path d="M0 0 C0 9 3 15 12 18 C6 18.4 2 17.2 -3 14.5 L-3 0 Z" fill={color} />
      </svg>
    </motion.div>
  )
}

/**
 * Lively text bubble: pops in small like a sent message, then types itself in word by word as
 * the words are sung, growing (layout animation) to fit. It stays the same component after its
 * line ends, so it keeps gliding with the stack. Only the live one re-renders, once per word.
 */
function LivelyTextBubble({
  e,
  palette,
  tail,
  live,
  isNew,
  seek,
}: {
  e: Entry
  palette: Palette
  tail: boolean
  live: boolean
  isNew: boolean
  seek: SeekLineProps
}) {
  const sent = e.side === 1
  const bg = sent ? palette.highlight : palette.accent
  const count = useTypedCount(e.line, live)
  const ref = useRef<HTMLDivElement>(null)
  // Motion only keeps pixel radii round while a box resizes, so 1.05em is turned into px here.
  // Read on first layout and whenever the bubble resizes (new word, window or size change).
  const [radius, setRadius] = useState<number | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      const px = Math.round(parseFloat(getComputedStyle(el).fontSize) * 1.05 * 10) / 10
      if (Number.isFinite(px)) setRadius((r) => (r === px ? r : px))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const words = e.line.words
  return (
    <motion.div
      {...seek}
      ref={ref}
      dir="auto"
      layout
      initial={isNew ? { opacity: 0, scale: 0.97, y: 8 } : false}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={{ ...POP, layout: SPRING }}
      style={{
        position: 'relative',
        alignSelf: sent ? 'flex-end' : 'flex-start',
        maxWidth: '74%',
        originX: sent ? 1 : 0,
        originY: 1,
        padding: '0.42em 0.75em 0.46em',
        borderRadius: radius ?? '1.05em',
        background: bg,
        color: sent ? '#fff' : RECEIVED_FG,
        lineHeight: 1.3,
        overflowWrap: 'anywhere',
      }}
    >
      {/* Its own layout node so the text is counter-scaled while the bubble grows. */}
      <motion.span layout="position" transition={SPRING} style={{ display: 'block' }}>
        {words.length === 0
          ? e.line.text
          : words.slice(0, count).map((w, i) => (
              <motion.span key={i} initial={live ? { opacity: 0 } : false} animate={{ opacity: 1 }} transition={WORD_IN}>
                {w.text}
                {i < count - 1 ? ' ' : ''}
              </motion.span>
            ))}
      </motion.span>
      {tail && <LayoutTail side={e.side} color={bg} />}
    </motion.div>
  )
}

function Bubble({
  e,
  palette,
  tail,
  live,
  isNew,
  preview,
  reduce,
  seek,
  lively = false,
}: {
  e: Entry
  palette: Palette
  tail: boolean
  live: boolean
  isNew: boolean
  preview: boolean
  reduce: boolean
  seek: SeekLineProps
  lively?: boolean
}) {
  if (lively && e.kind === 'text') return <LivelyTextBubble e={e} palette={palette} tail={tail} live={live} isNew={isNew} seek={seek} />
  const sent = e.side === 1
  const sentBg = palette.highlight
  const recvBg = palette.accent
  const animate = isNew && !preview

  const enter = animate
    ? reduce
      ? { opacity: 0 }
      : { opacity: 0, scale: 0.97, y: 8 }
    : false

  let body: React.ReactNode
  let tailColor: string
  if (e.kind === 'location') {
    tailColor = CARD_FOOTER
    const dist = (0.1 + rng(e.i + 3)() * 2.4).toFixed(1)
    body = (
      <div style={{ width: preview ? '11em' : '13.5em', maxWidth: '100%', borderRadius: '1.1em', overflow: 'hidden', background: CARD_FOOTER }}>
        <MapArt seed={e.i + 1} animatePin={animate} reduce={reduce} />
        <div style={{ padding: '0.5em 0.75em 0.6em' }}>
          <div
            style={{
              fontWeight: 600,
              fontSize: '0.88em',
              lineHeight: 1.25,
              color: '#fff',
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
            }}
          >
            <Words line={e.line} live={live} />
          </div>
          <div style={{ fontSize: '0.72em', color: palette.secondary, paddingTop: '0.15em' }}>Live · {dist} mi</div>
        </div>
      </div>
    )
  } else if (e.kind === 'payment') {
    tailColor = PAY_BG
    body = <PaymentCard e={e} palette={palette} live={live} countUp={animate && !reduce} />
  } else {
    tailColor = sent ? sentBg : recvBg
    body = (
      <div
        dir="auto"
        style={{
          padding: '0.42em 0.75em 0.46em',
          borderRadius: '1.05em',
          background: tailColor,
          color: sent ? '#fff' : RECEIVED_FG,
          lineHeight: 1.3,
          overflowWrap: 'anywhere',
        }}
      >
        <Words line={e.line} live={live} />
      </div>
    )
  }

  return (
    <motion.div
      {...seek}
      layout={preview ? false : 'position'}
      initial={enter}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={SPRING}
      style={{
        position: 'relative',
        alignSelf: sent ? 'flex-end' : 'flex-start',
        maxWidth: '74%',
        transformOrigin: sent ? 'right bottom' : 'left bottom',
      }}
    >
      {body}
      {/* Only plain text bubbles get the curled tail; cards stay clean rounded rectangles. */}
      {tail && e.kind === 'text' && <Tail side={e.side} color={tailColor} />}
    </motion.div>
  )
}

function PaymentCard({ e, palette, live, countUp }: { e: Entry; palette: Palette; live: boolean; countUp: boolean }) {
  const target = useMemo(() => amountFor(e.line.text, e.i), [e.line.text, e.i])
  const value = useCountUp(target, countUp)
  return (
    <div
      style={{
        position: 'relative',
        width: '12.5em',
        maxWidth: '100%',
        borderRadius: '1.1em',
        overflow: 'hidden',
        padding: '0.7em 0.85em 0.75em',
        background: `linear-gradient(135deg, #2a2a2e 0%, ${PAY_BG} 45%, #050505 100%)`,
        border: '1px solid rgba(255,255,255,0.12)',
        color: '#fff',
      }}
    >
      {/* Sheen */}
      <div
        aria-hidden
        style={{
          position: 'absolute',
          inset: 0,
          background: 'linear-gradient(115deg, transparent 30%, rgba(255,255,255,0.08) 45%, transparent 60%)',
          pointerEvents: 'none',
        }}
      />
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.68em', color: palette.secondary }}>
        <span style={{ fontWeight: 600, letterSpacing: '0.02em' }}>Payment</span>
        <span>{e.side === 1 ? 'Sent' : 'Received'}</span>
      </div>
      <div style={{ fontSize: '2em', fontWeight: 700, letterSpacing: '-0.02em', lineHeight: 1.15, fontVariantNumeric: 'tabular-nums' }}>
        {money(value)}
      </div>
      <div style={{ fontSize: '0.8em', color: palette.secondary, lineHeight: 1.3, paddingTop: '0.2em' }}>
        <Words line={e.line} live={live} />
      </div>
    </div>
  )
}

function Typing({ side, palette, preview, reduce }: { side: Side; palette: Palette; preview: boolean; reduce: boolean }) {
  return (
    <motion.div
      layout={preview ? false : 'position'}
      initial={preview ? false : { opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.97 }}
      transition={SPRING}
      style={{ position: 'relative', alignSelf: side ? 'flex-end' : 'flex-start', transformOrigin: side ? 'right bottom' : 'left bottom' }}
      aria-label="typing"
    >
      <div style={{ display: 'flex', gap: '0.25em', padding: '0.62em 0.8em', borderRadius: '1.05em', background: palette.accent }}>
        {[0, 1, 2].map((i) => (
          <motion.span
            key={i}
            animate={preview || reduce ? { opacity: 0.6 } : { opacity: [0.35, 0.9, 0.35], y: [0, -2.5, 0] }}
            transition={{ duration: 1.1, repeat: Infinity, delay: i * 0.18 }}
            style={{ width: '0.4em', height: '0.4em', borderRadius: '50%', background: 'rgba(235,235,245,0.75)', display: 'block' }}
          />
        ))}
      </div>
      <Tail side={side} color={palette.accent} />
    </motion.div>
  )
}

/**
 * Where in the song a message landed, on its own line under the bubble like iMessage:
 * right-aligned under sent bubbles, and under received ones lined up with the bubble's text.
 * With a label it doubles as the read receipt ("Delivered", or "Read 1:23").
 */
function TimeBelow({ ms, side, palette, label }: { ms: number | null; side: Side; palette: Palette; label?: string }) {
  return (
    <div
      style={{
        alignSelf: side ? 'flex-end' : 'flex-start',
        // Indent matches the text bubble's side padding (0.75em) so it starts under the text.
        padding: side ? '4px 0 0' : '4px 0 0 0.75em',
        lineHeight: 1.2,
        color: palette.secondary,
        fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap',
      }}
    >
      <span style={{ fontSize: '0.72em' }}>
        {label && <span style={{ fontWeight: 600 }}>{label}</span>}
        {label && ms !== null && ' '}
        {ms !== null && songTime(ms)}
      </span>
    </div>
  )
}

/** Centred timestamp like iMessage's "Today 9:41 PM", but the time is where we are in the song. */
function Stamp({ time, palette }: { time: string; palette: Palette }) {
  return (
    <div style={{ textAlign: 'center', fontSize: '0.62em', color: palette.secondary, padding: '0.5em 0 0.75em', flexShrink: 0 }}>
      <span style={{ fontWeight: 600 }}>Today</span> {time}
    </div>
  )
}

/** Song position as m:ss, or h:mm:ss past an hour. */
const songTime = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  const pad = (n: number) => String(n).padStart(2, '0')
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`
}

/** A new "conversation" starts after an instrumental break or a long pause between lines. */
const STAMP_GAP_MS = 15_000

// ---------- theme ----------

const MAX_MESSAGES = 30

/** Lively mode groups every moving piece so a bubble growing mid-line moves the whole stack. */
function MaybeLayoutGroup({ on, children }: { on: boolean; children: ReactNode }) {
  return on ? <LayoutGroup>{children}</LayoutGroup> : <>{children}</>
}

function Messages({ lyrics, track, palette, font, scale, preview = false, compact = false, motionLevel = 'lively' }: ThemeProps) {
  const { lineIndex } = useLyricCursor(lyrics)
  const reduce = !!useReducedMotion()
  // Calm is the original thread. Thumbnails, reduced motion and unsynced lyrics always get calm.
  const lively = motionLevel === 'lively' && !preview && !reduce && lyrics.synced
  const sides = useMemo(() => computeSides(lyrics.lines), [lyrics])
  const kinds = useMemo(() => computeKinds(lyrics.lines), [lyrics])
  const { show: typing, next } = useTypingVisible(lyrics, lineIndex)
  const transparent = palette.bg === 'transparent'
  const listRef = useRef<HTMLDivElement>(null)
  const seekLine = useSeekLine(lyrics, preview)

  const upto = lyrics.synced ? lineIndex : lyrics.lines.length - 1
  const entries: Entry[] = []
  for (let i = 0; i <= upto; i++) {
    const l = lyrics.lines[i]
    if (l && !l.gap) entries.push({ i, line: l, side: sides[i] ?? 0, kind: kinds[i] ?? 'text' })
  }
  const shown = entries.slice(-MAX_MESSAGES)
  const typingSide = (sides[next] ?? 0) as Side
  // Per-message song times need synced lyrics, and are too small to read in gallery thumbnails.
  const showTimes = lyrics.synced && !preview

  // Read receipt, like iMessage: only the most recent sent message gets one, in place of its time.
  // "Delivered" while it's still the line being sung, then "Read" at the song time the next line started.
  let lastSent = -1
  for (let k = shown.length - 1; k >= 0; k--)
    if (shown[k].side === 1) {
      lastSent = k
      break
    }
  const lastSentE = lastSent >= 0 ? shown[lastSent] : undefined
  const readAt = lastSentE && lastSentE.i < lineIndex ? (lyrics.lines[lastSentE.i + 1]?.start ?? null) : null
  const receipt = !lastSentE ? null : readAt !== null ? { label: 'Read', ms: readAt } : { label: 'Delivered', ms: null }

  // Unsynced lyrics: static thread you can scroll from the top.
  useEffect(() => {
    if (!lyrics.synced && listRef.current) listRef.current.scrollTop = 0
  }, [lyrics])

  const fontSize = preview ? `${5.2 * scale}cqmin` : `calc(clamp(15px, 2.7cqmin, 30px) * ${scale})`

  return (
    // Outer element defines the size container; cq units resolve against it on the inner one.
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', containerType: 'size' }}>
    <div
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        background: palette.bg,
        color: palette.text,
        fontFamily: font,
        fontSize,
        display: 'flex',
        flexDirection: 'column',
        WebkitFontSmoothing: 'antialiased',
      }}
    >
      <Header title={track?.title ?? 'Now playing'} artUrl={track?.artUrl ?? null} small={preview || compact} transparent={transparent} />

      <div
        ref={listRef}
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: lyrics.synced ? 'hidden' : 'auto',
          display: 'flex',
          flexDirection: 'column',
          // Bottom-anchored like a chat: newest stays just above the bottom edge.
          justifyContent: lyrics.synced ? 'flex-end' : 'flex-start',
          // The miniplayer card is too short to lift the newest message: it sits at the bottom there.
          padding: preview
            ? '0.4em 0.6em 0.5em'
            : compact
              ? '1em max(1em, 4cqw) 16px'
              : lively
                ? '1em max(1em, 4cqw) max(24px, 28cqh)'
                : '1em max(1em, 4cqw) 24px',
          // Lively: the newest message sits around the middle and older ones fade out toward the top.
          ...(lively && {
            maskImage: 'linear-gradient(to bottom, transparent 0%, #000 35%)',
            WebkitMaskImage: 'linear-gradient(to bottom, transparent 0%, #000 35%)',
          }),
        }}
      >
        <MaybeLayoutGroup on={lively}>
        <Slide on={lively}>
          <Stamp time={lyrics.synced && shown.length ? songTime(shown[0].line.start) : '0:00'} palette={palette} />
        </Slide>

        {shown.map((e, k) => {
          const nextE = shown[k + 1]
          const lastOfGroup = !nextE || nextE.side !== e.side
          // When the typing bubble continues this sender's group, it takes the tail instead.
          const tail = lastOfGroup && !(k === shown.length - 1 && typing && typingSide === e.side)
          const gapAfter = nextE && nextE.side !== e.side
          const prevE = shown[k - 1]
          // Stamp before a message that follows an instrumental break or a long pause.
          const stamp =
            lyrics.synced &&
            !!prevE &&
            (lyrics.lines.slice(prevE.i + 1, e.i).some((l) => l.gap) || e.line.start - prevE.line.start > STAMP_GAP_MS)
          return (
            <div
              key={e.i}
              style={{
                display: 'flex',
                flexDirection: 'column',
                flexShrink: 0,
                // With a time under every bubble, leave 8px before the next one (16px when the sender changes).
                paddingBottom: showTimes ? (gapAfter ? '16px' : '8px') : gapAfter ? '0.5em' : '0.12em',
              }}
            >
              {stamp && (
                <Slide on={lively}>
                  <Stamp time={songTime(e.line.start)} palette={palette} />
                </Slide>
              )}
              <Bubble
                e={e}
                palette={palette}
                tail={tail}
                live={lyrics.synced && e.i === lineIndex && !preview}
                isNew={lyrics.synced && e.i === lineIndex}
                preview={preview}
                reduce={reduce}
                seek={seekLine(e.i)}
                lively={lively}
              />
              {showTimes && (
                <Slide on={lively}>
                  {k === lastSent && receipt ? (
                    <TimeBelow ms={receipt.ms} label={receipt.label} side={e.side} palette={palette} />
                  ) : (
                    <TimeBelow ms={e.line.start} side={e.side} palette={palette} />
                  )}
                </Slide>
              )}
            </div>
          )
        })}

        <AnimatePresence>
          {typing && (
            <div key={`typing-${next}`} style={{ display: 'flex', flexDirection: 'column', flexShrink: 0, paddingTop: '0.25em' }}>
              <Typing side={typingSide} palette={palette} preview={preview} reduce={reduce} />
            </div>
          )}
        </AnimatePresence>
        </MaybeLayoutGroup>
      </div>
    </div>
    </div>
  )
}

const messages: ThemeDef = {
  id: 'messages',
  name: 'Messages',
  blurb: 'The song as a phone message thread, with shared-location and payment cards.',
  font: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Allo Sharp', system-ui, sans-serif",
  palette: {
    bg: '#000000',
    text: '#ffffff',
    highlight: '#0a84ff',
    secondary: 'rgba(235,235,245,0.6)',
    accent: '#26252a',
  },
  keepColors: true,
  Component: Messages,
}

export default messages
