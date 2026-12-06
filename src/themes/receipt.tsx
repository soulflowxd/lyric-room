import { motion, useReducedMotion } from 'motion/react'
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { useLyricCursor } from '../lib/clock'
import { useSeekLine, type SeekLineProps } from '../lib/seekLine'
import type { Line, Lyrics, Palette, ThemeDef, ThemeProps, Track } from '../lib/types'

/**
 * Receipt: a thermal printer feeds a paper receipt out of a slot. Each lyric line prints as a
 * line item; the word being sung is printed inverted. Old lines feed up and vanish into the slot,
 * and the bottom of the paper is torn off in a zig-zag.
 */

/** Ink and paper are physical: they stay fixed whatever the palette says. */
const INK = '#2a2622'
const PAPER = '#f3efe6'
/** How many line items stay mounted (older ones are long gone into the slot). */
const KEEP = 40

const GRAIN =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='140' height='140'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='1.1' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 1.4 -0.45'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>\")"

const KEYFRAMES = `
@keyframes rc-led { 0%, 100% { opacity: 1 } 50% { opacity: 0.3 } }
`

/** Zig-zag torn bottom edge (teeth 0.9em wide, 0.45em deep). */
const TORN: CSSProperties = {
  WebkitMask: 'conic-gradient(from -45deg at bottom, #0000, #000 1deg 89deg, #0000 90deg) 50% / 0.9em 100%',
  mask: 'conic-gradient(from -45deg at bottom, #0000, #000 1deg 89deg, #0000 90deg) 50% / 0.9em 100%',
}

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

const trackNo = (id: string | undefined) => {
  let h = 7
  for (const c of id ?? 'demo') h = (h * 31 + c.charCodeAt(0)) >>> 0
  return String(h % 10000).padStart(4, '0')
}

const Rule = ({ char = '-' }: { char?: string }) => (
  <div aria-hidden style={{ overflow: 'hidden', whiteSpace: 'nowrap', opacity: 0.7, margin: '0.35em 0' }}>
    {char.repeat(80)}
  </div>
)

const Row = ({ left, right, bold }: { left: ReactNode; right: ReactNode; bold?: boolean }) => (
  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1em', fontWeight: bold ? 700 : 400 }}>
    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{left}</span>
    <span style={{ flexShrink: 0 }}>{right}</span>
  </div>
)

/** A deterministic barcode for the track: bars of 1–3 units. */
function Barcode({ seed }: { seed: string }) {
  const bars = useMemo(() => {
    let h = 2166136261
    const out: number[] = []
    for (let i = 0; i < 46; i++) {
      h = Math.imul(h ^ (seed.charCodeAt(i % Math.max(1, seed.length)) || 7) ^ i, 16777619) >>> 0
      out.push(1 + (h % 3))
    }
    return out
  }, [seed])
  let x = 0
  const rects = bars.map((w, i) => {
    const r = i % 2 === 0 ? <rect key={i} x={x} y={0} width={w} height={30} /> : null
    x += w
    return r
  })
  return (
    <svg viewBox={`0 0 ${x} 30`} preserveAspectRatio="none" aria-hidden style={{ display: 'block', width: '70%', height: '2.6em', margin: '0.6em auto 0.2em', fill: INK }}>
      {rects}
    </svg>
  )
}

function Header({ track, palette, date }: { track: Track | null; palette: Palette; date: Date }) {
  const d = date.toLocaleDateString([], { year: 'numeric', month: '2-digit', day: '2-digit' })
  const t = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
  return (
    <div>
      <div style={{ textAlign: 'center', paddingTop: '1.6em' }}>
        <div style={{ color: palette.accent, letterSpacing: '0.4em' }}>* * *</div>
        <div style={{ fontWeight: 700, fontSize: '1.7em', letterSpacing: '0.12em', lineHeight: 1.15, transform: 'scaleY(1.25)', margin: '0.2em 0 0.25em' }}>
          LYRIC ROOM
        </div>
        <div>RECORDS &amp; SOUNDS</div>
        <div style={{ opacity: 0.75 }}>OPEN LATE · EVERY SONG</div>
      </div>
      <Rule char="=" />
      <Row left="TRACK #" right={trackNo(track?.id)} bold />
      <div style={{ fontWeight: 700, textTransform: 'uppercase', overflowWrap: 'anywhere', marginTop: '0.3em' }}>{track?.title ?? 'Untitled'}</div>
      {track?.artist && <div style={{ textTransform: 'uppercase', overflowWrap: 'anywhere' }}>{track.artist}</div>}
      {track?.album && <div style={{ opacity: 0.7, textTransform: 'uppercase', overflowWrap: 'anywhere' }}>{track.album}</div>}
      <div style={{ height: '0.4em' }} />
      <Row left={`DATE ${d}`} right={`TIME ${t}`} />
      <Rule />
      <div style={{ display: 'grid', gridTemplateColumns: '2.6em 1fr auto', gap: '0.8em', opacity: 0.75 }}>
        <span>QTY</span>
        <span>ITEM</span>
        <span>TIME</span>
      </div>
      <Rule />
    </div>
  )
}

type ItemProps = { line: Line; n: number; active: boolean; wordIndex: number; palette: Palette; seek: SeekLineProps }

function Item({ line, n, active, wordIndex, palette, seek }: ItemProps) {
  if (line.gap || !line.text.trim()) {
    return <div style={{ textAlign: 'center', opacity: 0.6, padding: '0.2em 0', letterSpacing: '0.2em' }}>~ INSTRUMENTAL ~</div>
  }
  const words = line.words.length ? line.words.map((w) => w.text) : line.text.split(/\s+/)
  return (
    <div {...seek} style={{ display: 'grid', gridTemplateColumns: '2.6em 1fr auto', gap: '0.8em', padding: '0.15em 0', alignItems: 'start' }}>
      <span style={{ opacity: 0.75 }}>{String(n).padStart(2, '0')}</span>
      <span style={{ textTransform: 'uppercase', overflowWrap: 'anywhere', minWidth: 0 }}>
        {words.map((w, i) => {
          const on = active && i === wordIndex
          return (
            <span key={i}>
              <span
                style={{
                  background: on ? palette.highlight : 'transparent',
                  color: on ? PAPER : undefined,
                  fontWeight: on ? 700 : undefined,
                  textShadow: on ? 'none' : undefined,
                  // Above the speckle layer, so the inverted block stays solid black.
                  position: on ? 'relative' : undefined,
                  zIndex: on ? 2 : undefined,
                  // Not printed yet on this line: faint, like a head running low on heat.
                  opacity: active && i > wordIndex ? 0.42 : 1,
                  padding: '0 0.15em',
                  margin: '0 -0.15em',
                  borderRadius: '0.08em',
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
      <span style={{ opacity: 0.75 }}>{fmtTime(line.start)}</span>
    </div>
  )
}

function Footer({ lyrics, track }: { lyrics: Lyrics; track: Track | null }) {
  const sung = lyrics.lines.filter((l) => !l.gap && l.text.trim()).length
  const total = track?.durationMs || lyrics.lines.at(-1)?.end || 0
  return (
    <div>
      <Rule />
      <Row left="ITEMS" right={sung} />
      <Row left="TOTAL" right={fmtTime(total)} bold />
      <Rule char="=" />
      <div style={{ textAlign: 'center', marginTop: '0.4em' }}>THANK YOU FOR LISTENING</div>
      <Barcode seed={track?.id ?? 'lyric-room'} />
      <div style={{ textAlign: 'center', letterSpacing: '0.3em', opacity: 0.8 }}>{trackNo(track?.id)}</div>
      <div style={{ textAlign: 'center', opacity: 0.7, marginTop: '0.4em' }}>* KEEP THIS RECEIPT *</div>
    </div>
  )
}

/** One fed-out piece of paper: grows from zero height while the print head reveals it top to bottom. */
function Feed({ children, animate }: { children: ReactNode; animate: boolean }) {
  return (
    <motion.div
      initial={animate ? { height: 0, clipPath: 'inset(0 0 100% 0)' } : false}
      animate={{ height: 'auto', clipPath: 'inset(0 0 0% 0)' }}
      transition={{ height: { type: 'spring', stiffness: 260, damping: 34 }, clipPath: { duration: 0.32, ease: 'linear' } }}
      style={{ overflow: 'hidden' }}
    >
      {children}
    </motion.div>
  )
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
    const sung = !l.gap && !!l.text.trim()
    if (sung) n++
    // Collapse runs of instrumental gaps into one printed marker.
    if (!sung && items.length && (items.at(-1)!.line.gap || !items.at(-1)!.line.text.trim())) continue
    items.push({ line: l, i, n })
  }
  const lastSung = lyrics.lines.findLastIndex((l) => !l.gap && !!l.text.trim())
  const done = plain || (lineIndex >= lastSung && lastSung >= 0)
  // Unsynced lyrics scroll, so print the whole song; synced receipts keep only the recent tail.
  const shown = plain ? items : items.slice(-KEEP)

  // Font: fits ~34 monospace columns in the paper; never wider than the window.
  const fontSize = preview ? '4.2cqw' : `min(3.7cqw, max(11px, ${(2.7 * scale).toFixed(2)}cqh))`
  const slotTop = preview ? '4cqh' : 'calc(56px + 1cqh)'

  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', containerType: 'size' }}>
      <style>{KEYFRAMES}</style>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: overlay
            ? 'transparent'
            : `radial-gradient(90% 70% at 50% 35%, color-mix(in srgb, ${palette.bg} 70%, #5a4636) 0%, ${palette.bg} 75%)`,
          fontFamily: font,
          fontSize,
          lineHeight: 1.35,
          color: INK,
        }}
      >
        {!overlay && !preview && (
          <div aria-hidden style={{ position: 'absolute', inset: 0, backgroundImage: GRAIN, opacity: 0.05, mixBlendMode: 'overlay' }} />
        )}

        {/* Paper: bottom-anchored, so as it grows the oldest lines slide up under the printer. */}
        <div
          style={{
            position: 'absolute',
            top: `calc(${slotTop} + 2.2em)`,
            bottom: preview ? '2cqh' : '3cqh',
            left: '50%',
            width: '23em',
            maxWidth: '94cqw',
            transform: 'translateX(-50%)',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: plain ? 'flex-start' : 'flex-end',
            overflowX: 'hidden',
            overflowY: plain ? 'auto' : 'hidden',
            scrollbarWidth: 'none',
            filter: overlay ? 'drop-shadow(0 0.3em 0.8em rgba(0,0,0,0.6))' : 'drop-shadow(0 0.5em 0.7em rgba(0,0,0,0.45))',
          }}
        >
          <div
            style={{
              position: 'relative',
              flexShrink: 0,
              background: `linear-gradient(90deg, #e9e4d9 0%, ${PAPER} 8%, #f7f4ed 50%, ${PAPER} 92%, #e6e1d5 100%)`,
              padding: '0 1.2em 2em',
              textShadow: '0 0 0.6px rgba(42,38,34,0.45)',
              ...TORN,
            }}
          >
            {/* Thermal speckle: lightens the ink in places so it reads slightly faded. */}
            {!preview && (
              <div
                aria-hidden
                style={{ position: 'absolute', inset: 0, backgroundImage: GRAIN, backgroundSize: '9em', opacity: 0.26, mixBlendMode: 'screen', pointerEvents: 'none', zIndex: 1 }}
              />
            )}
            <div style={{ position: 'relative', opacity: 0.9 }}>
              <Header track={track} palette={palette} date={date} />
              {shown.map(({ line, i, n: num }) => (
                <Feed key={i} animate={animate}>
                  <Item line={line} n={num} active={!plain && i === lineIndex} wordIndex={wordIndex} palette={palette} seek={seekLine(i)} />
                </Feed>
              ))}
              {!plain && lineIndex < 0 && (
                <div style={{ textAlign: 'center', opacity: 0.55, padding: '0.3em 0' }}>WAITING FOR FIRST LINE</div>
              )}
              {done && (
                <Feed animate={animate}>
                  <Footer lyrics={lyrics} track={track} />
                </Feed>
              )}
            </div>
          </div>
        </div>

        {/* The printer: a dark housing with the slot the paper comes out of. */}
        <div
          style={{
            position: 'absolute',
            top: slotTop,
            left: '50%',
            transform: 'translateX(-50%)',
            width: '26em',
            maxWidth: '99cqw',
            height: '2.6em',
            borderRadius: '0.7em 0.7em 0.35em 0.35em',
            background: 'linear-gradient(180deg, #3a3835 0%, #262422 55%, #1b1a18 100%)',
            boxShadow: '0 0.4em 1em rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.12)',
            zIndex: 2,
          }}
        >
          <div
            style={{
              position: 'absolute',
              left: '50%',
              top: '0.75em',
              transform: 'translateX(-50%)',
              display: 'flex',
              alignItems: 'center',
              gap: '0.6em',
              fontFamily: font,
              fontSize: '0.55em',
              letterSpacing: '0.35em',
              color: 'rgba(255,255,255,0.35)',
              whiteSpace: 'nowrap',
            }}
          >
            <span
              style={{
                width: '0.8em',
                height: '0.8em',
                borderRadius: '50%',
                background: '#6fe08a',
                boxShadow: '0 0 0.8em #6fe08a',
                animation: animate ? 'rc-led 1.2s ease-in-out infinite' : undefined,
              }}
            />
            THERMAL 80
          </div>
          {/* Slot lip: the paper disappears into this dark line. */}
          <div
            style={{
              position: 'absolute',
              left: '5%',
              right: '5%',
              bottom: '0.3em',
              height: '0.35em',
              borderRadius: '0.2em',
              background: '#050505',
              boxShadow: 'inset 0 0.15em 0.2em rgba(0,0,0,0.9), 0 1px 0 rgba(255,255,255,0.08)',
            }}
          />
        </div>
        {/* Shadow the housing casts on the paper right under the slot. */}
        <div
          aria-hidden
          style={{
            position: 'absolute',
            top: `calc(${slotTop} + 2.2em)`,
            left: '50%',
            transform: 'translateX(-50%)',
            width: '23em',
            maxWidth: '94cqw',
            height: '1.4em',
            background: 'linear-gradient(180deg, rgba(0,0,0,0.35), transparent)',
            pointerEvents: 'none',
            zIndex: 1,
          }}
        />
      </div>
    </div>
  )
}

const receipt: ThemeDef = {
  id: 'receipt',
  name: 'Receipt',
  blurb: 'A thermal printer feeds out a receipt, one lyric line item at a time.',
  font: "'Space Mono', 'JetBrains Mono Variable', ui-monospace, monospace",
  keepColors: true,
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
