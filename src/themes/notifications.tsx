import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useState } from 'react'
import { useLyricCursor } from '../lib/clock'
import { useSeekLine, type SeekLineProps } from '../lib/seekLine'
import type { Line, Palette, ThemeDef, ThemeProps, Track } from '../lib/types'

const VISIBLE = 4

function useClockTime() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 15_000)
    return () => clearInterval(id)
  }, [])
  return now
}

function Icon({ track, palette }: { track: Track | null; palette: Palette }) {
  const size = '1.9em'
  if (track?.artUrl) {
    return <img src={track.artUrl} alt="" style={{ width: size, height: size, borderRadius: '0.45em', objectFit: 'cover', flexShrink: 0 }} />
  }
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: '0.45em',
        flexShrink: 0,
        display: 'grid',
        placeItems: 'center',
        background: `linear-gradient(135deg, ${palette.highlight}, ${palette.accent})`,
        color: '#fff',
        fontSize: '1.1em',
      }}
    >
      ♪
    </div>
  )
}

function Card({
  line,
  track,
  palette,
  depth,
  active,
  wordIndex,
  reduce,
  transparent,
  pile,
  seek,
}: {
  pile: boolean
  seek: SeekLineProps
  line: Line
  track: Track | null
  palette: Palette
  depth: number
  active: boolean
  wordIndex: number
  reduce: boolean | null
  transparent: boolean
}) {
  return (
    <motion.div
      {...seek}
      layout={!reduce}
      initial={reduce ? { opacity: 0 } : { opacity: 0, y: -24, scale: 0.97 }}
      animate={{ opacity: 1 - depth * 0.16, y: 0, scale: 1 - depth * 0.012 }}
      exit={{ opacity: 0, scale: 0.94 }}
      transition={reduce ? { duration: 0.2 } : { type: 'spring', stiffness: 360, damping: 32 }}
      style={{
        width: '100%',
        boxSizing: 'border-box',
        display: 'flex',
        gap: '0.6em',
        alignItems: 'flex-start',
        padding: '0.7em 0.8em',
        borderRadius: '1.1em',
        background: transparent ? 'rgba(20,20,28,0.72)' : 'rgba(255,255,255,0.14)',
        backdropFilter: 'blur(24px) saturate(1.6)',
        border: '1px solid rgba(255,255,255,0.12)',
        color: palette.text,
        transformOrigin: 'top center',
        zIndex: 10 - depth,
        position: 'relative',
      }}
    >
      {pile &&
        // Older notifications collapsed under this card: two slivers peeking out below it,
        // attached to the card so they scale and fade with it.
        [0, 1].map((k) => (
          <div
            key={k}
            aria-hidden
            style={{
              position: 'absolute',
              left: `${(k + 1) * 4}%`,
              right: `${(k + 1) * 4}%`,
              top: k === 0 ? '100%' : 'calc(100% + 0.42em)',
              height: '0.42em',
              borderRadius: '0 0 0.9em 0.9em',
              background: transparent ? `rgba(20,20,28,${0.55 - k * 0.15})` : `rgba(255,255,255,${0.1 - k * 0.03})`,
              backdropFilter: 'blur(24px)',
              border: '1px solid rgba(255,255,255,0.1)',
              borderTop: 'none',
            }}
          />
        ))}
      <Icon track={track} palette={palette} />
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5em', fontSize: '0.72em', color: palette.secondary }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {track?.artist || 'Now playing'}
          </span>
          <span style={{ flexShrink: 0 }}>{depth === 0 ? 'now' : `${depth}m ago`}</span>
        </div>
        <div style={{ fontWeight: 600, fontSize: '0.95em', letterSpacing: '-0.01em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {track?.title ?? 'Lyrics'}
        </div>
        <div style={{ fontSize: '0.95em', lineHeight: 1.3, letterSpacing: '-0.01em' }}>
          {line.words.length
            ? line.words.map((w, i) => (
                <span
                  key={i}
                  style={{
                    opacity: !active || i <= wordIndex ? 1 : 0.4,
                    color: active && i === wordIndex ? palette.highlight : undefined,
                    transition: 'opacity 140ms, color 140ms',
                  }}
                >
                  {w.text}
                  {i < line.words.length - 1 ? ' ' : ''}
                </span>
              ))
            : line.text}
        </div>
      </div>
    </motion.div>
  )
}

function Notifications({ lyrics, track, palette, font, scale, preview, overlay }: ThemeProps) {
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const reduce = useReducedMotion()
  const now = useClockTime()
  const transparent = palette.bg === 'transparent'
  const seekLine = useSeekLine(lyrics, preview)

  // Newest first: lines already started (or the whole song when unsynced).
  const started: { line: Line; i: number }[] = []
  const upto = lyrics.synced ? lineIndex : lyrics.lines.length - 1
  for (let i = upto; i >= 0 && started.length < VISIBLE + 2; i--) {
    const l = lyrics.lines[i]
    if (!l.gap) started.push({ line: l, i })
  }
  const visible = started.slice(0, preview ? 3 : VISIBLE)
  const piled = started.length > visible.length
  const current = lyrics.lines[lineIndex]
  const inGap = lyrics.synced && (lineIndex < 0 || current?.gap)

  const time = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M$/i, '')
  const date = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })
  const shadow = transparent || overlay ? '0 2px 12px rgba(0,0,0,0.6)' : undefined

  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', containerType: 'size' }}>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: transparent
            ? 'transparent'
            : `radial-gradient(120% 80% at 20% 0%, color-mix(in srgb, ${palette.accent} 55%, ${palette.bg}), transparent 60%), radial-gradient(120% 90% at 100% 100%, color-mix(in srgb, ${palette.highlight} 35%, ${palette.bg}), transparent 60%), ${palette.bg}`,
        }}
      />
      {!transparent && track?.artUrl && !preview && (
        <img
          src={track.artUrl}
          alt=""
          aria-hidden
          style={{ position: 'absolute', inset: '-10%', width: '120%', height: '120%', objectFit: 'cover', filter: 'blur(60px) saturate(1.3)', opacity: 0.35 }}
        />
      )}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          fontFamily: font,
          color: palette.text,
          textShadow: shadow,
          fontSize: `calc(${preview ? 4.4 : 2.1}cqmin * ${scale})`,
          paddingTop: preview ? '0.8em' : 'calc(56px + 1em)',
          boxSizing: 'border-box',
        }}
      >
        <div style={{ fontSize: '1em', fontWeight: 600, opacity: 0.9, letterSpacing: '-0.01em' }}>{date}</div>
        <div style={{ fontSize: '5.2em', fontWeight: 650, lineHeight: 1, letterSpacing: '-0.045em', fontVariantNumeric: 'tabular-nums' }}>{time}</div>

        <div style={{ position: 'relative', width: 'min(92%, 30em)', marginTop: '1.4em', display: 'flex', flexDirection: 'column', gap: '0.5em' }}>
          {inGap && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              style={{
                alignSelf: 'center',
                padding: '0.3em 1em',
                borderRadius: '999px',
                background: 'rgba(255,255,255,0.14)',
                backdropFilter: 'blur(16px)',
                color: palette.secondary,
                letterSpacing: '0.3em',
              }}
            >
              {lineIndex < 0 ? `${track?.title ?? ''}${track?.artist ? ` · ${track.artist}` : ''}` : '• • •'}
            </motion.div>
          )}
          <AnimatePresence initial={false}>
            {visible.map(({ line, i }, depth) => (
              <Card
                key={i}
                line={line}
                track={track}
                palette={palette}
                depth={depth}
                active={lyrics.synced && i === lineIndex}
                wordIndex={wordIndex}
                reduce={reduce}
                transparent={transparent}
                pile={piled && depth === visible.length - 1}
                seek={seekLine(i)}
              />
            ))}
          </AnimatePresence>
        </div>
      </div>
    </div>
  )
}

const notifications: ThemeDef = {
  id: 'notifications',
  name: 'Notifications',
  blurb: 'A lock screen where every lyric line arrives as a notification.',
  // iPhone system font where available (Mac), otherwise Inter with optical sizing, its closest open match.
  font: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter Variable', system-ui, sans-serif",
  palette: {
    bg: '#0d0b1a',
    text: '#ffffff',
    highlight: '#ffd36e',
    secondary: 'rgba(255,255,255,0.6)',
    accent: '#5b3fd6',
  },
  Component: Notifications,
}

export default notifications
