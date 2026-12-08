import { AnimatePresence, motion, useReducedMotion } from '../lib/motion'
import { useEffect, useState } from 'react'
import { useLyricCursor } from '../lib/clock'
import { Fit, fitSize } from '../lib/fitText'
import type { Lyrics, Palette, ThemeDef, ThemeProps, Track } from '../lib/types'

/**
 * Cinema: the song as a film scene. Letterbox bars, a blurred Ken Burns drift over the album art
 * (or a moody grade without art), film grain and a vignette. Lyrics are classic subtitles at the
 * bottom (max two lines), and every new song opens with a small title card.
 */

/** Scope aspect ratio: the bars fill whatever the window has beyond it. */
const BARS = 'max(3.5cqh, calc((100cqh - 100cqw / 2.39) / 2))'
const TITLE_FONT = "'Fraunces', Georgia, serif"
const CARD_MS = 6500

const SUB_SHADOW = '0 0.05em 0.08em rgba(0,0,0,0.95), 0 0 0.35em rgba(0,0,0,0.6)'

const GRAIN =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='180' height='180'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='3' stitchTiles='stitch'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>\")"

const KEYFRAMES = `
@keyframes cin-kb { 0% { transform: scale(1.18) translate(-2.5%, -1.5%) } 100% { transform: scale(1.34) translate(2.5%, 2%) } }
@keyframes cin-mood { 0% { transform: translate(-6%, -4%) scale(1) } 100% { transform: translate(6%, 4%) scale(1.15) } }
@keyframes cin-grain { 0% { transform: translate(0,0) } 20% { transform: translate(-7%,4%) } 40% { transform: translate(5%,-6%) } 60% { transform: translate(-3%,8%) } 80% { transform: translate(8%,-2%) } 100% { transform: translate(0,0) } }
@keyframes cin-flicker { 0%, 100% { opacity: 0 } 47% { opacity: 0.04 } 50% { opacity: 0.09 } 53% { opacity: 0.02 } }
@keyframes cin-roll { from { transform: translateY(0) } to { transform: translateY(calc(-100% - 100cqh)) } }
`

/** Splits a line into at most two subtitle rows, bottom-heavy like real subtitles. */
function splitRows(words: string[]): number[][] {
  const idx = words.map((_, i) => i)
  const total = words.join(' ').length
  if (total <= 38 || words.length < 2) return [idx]
  let best = 1
  let bestScore = Infinity
  for (let k = 1; k < words.length; k++) {
    const a = words.slice(0, k).join(' ').length
    const b = words.slice(k).join(' ').length
    // Balanced, with a small preference for a shorter top row.
    const score = Math.max(a, b) + (a > b ? 2 : 0)
    if (score < bestScore) {
      bestScore = score
      best = k
    }
  }
  return [idx.slice(0, best), idx.slice(best)]
}

function Backdrop({ track, palette, animate, preview }: { track: Track | null; palette: Palette; animate: boolean; preview: boolean }) {
  return (
    <div aria-hidden style={{ position: 'absolute', inset: 0, overflow: 'hidden', background: '#050507' }}>
      {track?.artUrl ? (
        <img
          src={track.artUrl}
          alt=""
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            filter: `blur(${preview ? 6 : 14}px) saturate(1.15) brightness(0.55) contrast(1.05)`,
            transform: 'scale(1.2)',
            animation: animate ? 'cin-kb 42s ease-in-out infinite alternate' : undefined,
          }}
        />
      ) : (
        // No art: a moody teal-and-amber grade that slowly drifts.
        <div
          style={{
            position: 'absolute',
            inset: '-15%',
            background: `radial-gradient(45% 55% at 28% 38%, color-mix(in srgb, ${palette.accent} 55%, transparent), transparent 70%),
              radial-gradient(40% 50% at 74% 62%, color-mix(in srgb, ${palette.highlight} 30%, transparent), transparent 70%),
              radial-gradient(70% 70% at 50% 50%, #1a2128, #07080a 80%)`,
            filter: 'blur(20px)',
            animation: animate ? 'cin-mood 36s ease-in-out infinite alternate' : undefined,
          }}
        />
      )}
      {/* Colour grade: cool shadows, warm highlights. */}
      <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(180deg, rgba(10,30,40,0.35), rgba(40,20,5,0.25))', mixBlendMode: 'soft-light' }} />
      {/* Vignette, heavier at the bottom so subtitles sit on darkness. */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: 'radial-gradient(ellipse 75% 70% at 50% 45%, transparent 35%, rgba(0,0,0,0.75) 100%), linear-gradient(180deg, transparent 55%, rgba(0,0,0,0.45))',
        }}
      />
      {!preview && (
        <>
          <div
            style={{
              position: 'absolute',
              inset: '-20%',
              backgroundImage: GRAIN,
              backgroundSize: '180px',
              opacity: 0.13,
              mixBlendMode: 'overlay',
              animation: animate ? 'cin-grain 0.9s steps(5) infinite' : undefined,
            }}
          />
          {animate && <div style={{ position: 'absolute', inset: 0, background: '#fff8e8', animation: 'cin-flicker 3.7s linear infinite' }} />}
        </>
      )}
    </div>
  )
}

function Subtitle({ words, current, palette, scale }: { words: string[]; current: number; palette: Palette; scale: number }) {
  const rows = splitRows(words)
  const size = fitSize(`min(${(4.6 * scale).toFixed(2)}cqh, ${(3.4 * scale).toFixed(2)}cqw)`)
  // Always two row slots, so a one-row subtitle sits on the bottom row like in the cinema.
  const slots = rows.length === 1 ? [null, rows[0]] : rows
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', fontSize: size, lineHeight: 1.3, padding: '0.1em 0.3em' }}>
      {slots.map((row, r) => (
        <div key={r} style={{ whiteSpace: 'nowrap', minHeight: '1.3em' }}>
          {row?.map((wi, k) => {
            const on = wi === current
            return (
              <span key={wi}>
                <span
                  style={{
                    color: on ? palette.highlight : palette.text,
                    opacity: on ? 1 : 0.84,
                    textShadow: on ? `${SUB_SHADOW}, 0 0 0.5em rgba(255,255,255,0.28)` : SUB_SHADOW,
                    transition: 'opacity 160ms ease, color 160ms ease',
                  }}
                >
                  {words[wi]}
                </span>
                {k < row.length - 1 ? ' ' : ''}
              </span>
            )
          })}
        </div>
      ))}
    </div>
  )
}

/** Opening credit: small caps line, the title in a serif italic, and the artist. */
function TitleCard({ track, palette, reduce }: { track: Track | null; palette: Palette; reduce: boolean }) {
  return (
    <motion.div
      initial={reduce ? { opacity: 0 } : { opacity: 0, letterSpacing: '0.02em', filter: 'blur(6px)' }}
      animate={{ opacity: 1, letterSpacing: '0em', filter: 'blur(0px)' }}
      exit={{ opacity: 0, transition: { duration: 1.1 } }}
      transition={{ duration: reduce ? 0.3 : 1.8, ease: [0.22, 1, 0.36, 1] }}
      style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', color: palette.text, textShadow: '0 0.05em 0.3em rgba(0,0,0,0.7)' }}
    >
      <div style={{ fontFamily: TITLE_FONT, fontSize: fitSize('1.6cqh'), letterSpacing: '0.5em', textTransform: 'uppercase', opacity: 0.7, whiteSpace: 'nowrap', paddingLeft: '0.5em' }}>
        Lyric Room presents
      </div>
      <div style={{ fontFamily: TITLE_FONT, fontStyle: 'italic', fontSize: fitSize('7cqh'), lineHeight: 1.15, whiteSpace: 'nowrap', margin: '0.15em 0', padding: '0 0.1em' }}>
        {track?.title ?? 'Untitled'}
      </div>
      <div style={{ width: fitSize('9cqh'), height: 1, background: palette.text, opacity: 0.45, margin: `${fitSize('1cqh')} 0` }} />
      {track?.artist && (
        <div style={{ fontFamily: TITLE_FONT, fontSize: fitSize('2cqh'), letterSpacing: '0.35em', textTransform: 'uppercase', whiteSpace: 'nowrap', paddingLeft: '0.35em', opacity: 0.9 }}>
          {track.artist}
        </div>
      )}
    </motion.div>
  )
}

/** Unsynced lyrics: an end-credits roll (or a plain scrolling list with reduced motion). */
function Credits({ lyrics, palette, scale, roll }: { lyrics: Lyrics; palette: Palette; scale: number; roll: boolean }) {
  const lines = lyrics.lines.filter((l) => !l.gap && l.text.trim())
  return (
    <div style={{ position: 'absolute', inset: 0, overflow: roll ? 'hidden' : 'auto' }}>
      <div
        style={{
          position: roll ? 'absolute' : 'relative',
          top: roll ? '100%' : undefined,
          left: 0,
          right: 0,
          padding: '6cqh 10cqw',
          textAlign: 'center',
          color: palette.text,
          fontSize: `${(3.2 * scale).toFixed(2)}cqh`,
          lineHeight: 1.6,
          textShadow: SUB_SHADOW,
          overflowWrap: 'anywhere',
          animation: roll ? `cin-roll ${Math.max(30, lines.length * 2.6)}s linear infinite` : undefined,
        }}
      >
        {lines.map((l, i) => (
          <div key={i}>{l.text}</div>
        ))}
      </div>
    </div>
  )
}

function Cinema({ lyrics, track, palette, font, scale, preview = false, overlay: overlayProp }: ThemeProps) {
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const reduce = !!useReducedMotion()
  const overlay = !!overlayProp || palette.bg === 'transparent'
  const animate = !reduce && !preview
  // Thumbnails are tiny: subtitles there are drawn larger so they stay legible.
  const subScale = preview ? 1.9 : scale

  // Opening title card for a few seconds whenever a new song starts.
  const id = track?.id ?? null
  const [card, setCard] = useState({ id, open: true })
  if (card.id !== id) setCard({ id, open: true })
  useEffect(() => {
    const t = window.setTimeout(() => setCard((c) => (c.id === id ? { ...c, open: false } : c)), CARD_MS)
    return () => clearTimeout(t)
  }, [id])
  const showCard = !preview && !!track && ((card.id === id && card.open) || (lyrics.synced && lineIndex < 0))

  const line = lyrics.lines[lineIndex]
  const words = line && !line.gap ? (line.words.length ? line.words.map((w) => w.text) : line.text.split(/\s+/)).filter(Boolean) : []
  let subKey: string | null = null
  let sub: React.ReactNode = null
  if (lyrics.synced && lineIndex >= 0) {
    if (words.length) {
      subKey = `l${lineIndex}`
      sub = <Subtitle words={words} current={wordIndex} palette={palette} scale={subScale} />
    } else {
      subKey = `g${lineIndex}`
      sub = (
        <div style={{ fontSize: fitSize(`${(4 * scale).toFixed(2)}cqh`), fontStyle: 'italic', color: palette.secondary, textShadow: SUB_SHADOW, letterSpacing: '0.4em', lineHeight: 1.3, paddingLeft: '0.4em' }}>
          ♪ ♪
        </div>
      )
    }
  }

  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', containerType: 'size' }}>
      <style>{KEYFRAMES}</style>
      <div style={{ position: 'absolute', inset: 0, fontFamily: font, fontWeight: 500, color: palette.text, WebkitFontSmoothing: 'antialiased' }}>
        {!overlay && <Backdrop track={track} palette={palette} animate={animate} preview={preview} />}

        {/* The picture area between the bars. */}
        <div style={{ position: 'absolute', left: 0, right: 0, top: overlay ? 56 : BARS, bottom: overlay ? 0 : BARS, overflow: 'hidden' }}>
          {!lyrics.synced ? (
            <Credits lyrics={lyrics} palette={palette} scale={scale} roll={animate} />
          ) : (
            <>
              <AnimatePresence>
                {showCard && (
                  <motion.div key={`card-${track?.id}`} style={{ position: 'absolute', inset: 0 }} exit={{ opacity: 0, transition: { duration: 1.1 } }}>
                    <Fit padTop={overlay ? '6cqh' : 'max(6cqh, calc(var(--top-bar, 56px) - (100cqh - 100cqw / 2.39) / 2))'} padX="10cqw" padBottom="24cqh" headroom={1.08}>
                      <TitleCard track={track} palette={palette} reduce={reduce} />
                    </Fit>
                  </motion.div>
                )}
              </AnimatePresence>
              {/* Subtitle zone: the lower part of the picture. */}
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  bottom: '5cqh',
                  // Exactly two subtitle rows tall (plus padding), so text sits just above the bottom bar.
                  height: `calc(2.85 * min(${(4.6 * subScale).toFixed(2)}cqh, ${(3.4 * subScale).toFixed(2)}cqw))`,
                }}
              >
{/* Subtitles hard-cut like in the cinema: the old one goes at once, the new one fades in briefly. */}
                {subKey && (
                  <motion.div
                    key={subKey}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: reduce ? 0.05 : 0.14 }}
                    style={{ position: 'absolute', inset: 0 }}
                  >
                    <Fit padTop="0px" padX="6cqw" padBottom="0px" headroom={1.04}>
                      {sub}
                    </Fit>
                  </motion.div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Letterbox bars (drawn over everything; the top bar sits under the app's top bar). */}
        {!overlay && (
          <>
            <div style={{ position: 'absolute', left: 0, right: 0, top: 0, height: BARS, background: '#000' }} />
            <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: BARS, background: '#000' }} />
          </>
        )}
      </div>
    </div>
  )
}

const cinema: ThemeDef = {
  id: 'cinema',
  name: 'Cinema',
  blurb: 'A film scene: letterbox bars, drifting blurred album art, grain, and lyrics as classic subtitles.',
  font: "'Allo Sharp', system-ui, sans-serif",
  // Subtitles stay white by convention; the album shows through the backdrop instead.
  keepColors: true,
  artColors: { bg: 'bg', accent: 'accent' },
  ownBackground: true,
  palette: {
    bg: '#06070a',
    text: '#f4f4f2',
    highlight: '#ffffff',
    secondary: 'rgba(244,244,242,0.6)',
    accent: '#1f6f78',
  },
  Component: Cinema,
}

export default cinema
