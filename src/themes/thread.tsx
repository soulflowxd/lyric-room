import { AnimatePresence, motion, useReducedMotion } from '../lib/motion'
import { useMemo } from 'react'
import { useLyricCursor, useNow } from '../lib/clock'
import type { Line, Lyrics, Palette, ThemeDef, ThemeProps } from '../lib/types'

import { chatSides as computeSides, type Side } from '../lib/chat'
import { useSeekLine, type SeekLineProps } from '../lib/seekLine'

function bubbleColors(side: Side, palette: Palette) {
  return side === 1
    ? { bg: palette.accent, fg: '#ffffff' }
    : { bg: `color-mix(in srgb, ${palette.text} 12%, transparent)`, fg: palette.text }
}

function Dots({ palette, side, reduce }: { palette: Palette; side: Side; reduce: boolean | null }) {
  const { bg, fg } = bubbleColors(side, palette)
  return (
    <motion.div
      layout
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.97 }}
      transition={{ type: 'spring', stiffness: 400, damping: 30 }}
      style={{
        alignSelf: side ? 'flex-end' : 'flex-start',
        transformOrigin: side ? 'right bottom' : 'left bottom',
        display: 'flex',
        gap: '0.35em',
        padding: '0.7em 0.9em',
        borderRadius: '1.1em',
        background: bg,
      }}
      aria-label="typing"
    >
      {[0, 1, 2].map((i) => (
        <motion.span
          key={i}
          animate={reduce ? { opacity: 0.6 } : { opacity: [0.3, 1, 0.3], y: [0, -2, 0] }}
          transition={{ duration: 1, repeat: Infinity, delay: i * 0.15 }}
          style={{ width: '0.42em', height: '0.42em', borderRadius: '50%', background: fg, display: 'block' }}
        />
      ))}
    </motion.div>
  )
}

/** Typing indicator: during gaps, before the first line, and ~700ms before each new line. */
function TypingSlot({ lyrics, lineIndex, sides, palette }: { lyrics: Lyrics; lineIndex: number; sides: Side[]; palette: Palette }) {
  const t = useNow()
  const reduce = useReducedMotion()
  let next = lineIndex + 1
  while (next < lyrics.lines.length && lyrics.lines[next].gap) next++
  const nextLine = lyrics.lines[next]
  const cur = lyrics.lines[lineIndex]
  const show =
    !!nextLine &&
    (t >= nextLine.start - 700 || cur?.gap === true || (lineIndex === -1 && t >= nextLine.start - 2500))
  return <AnimatePresence>{show && <Dots key={`dots-${next}`} palette={palette} side={sides[next] ?? 0} reduce={reduce} />}</AnimatePresence>
}

function Bubble({
  line,
  side,
  active,
  wordIndex,
  palette,
  reduce,
  prevSame,
  nextSame,
  seek,
}: {
  line: Line
  side: Side
  active: boolean
  wordIndex: number
  palette: Palette
  reduce: boolean | null
  /** Previous / next bubble comes from the same sender: stack tightly and square off the touching corners. */
  prevSame: boolean
  nextSame: boolean
  seek: SeekLineProps
}) {
  const { bg, fg } = bubbleColors(side, palette)
  // Messenger-style grouping: the sender-side corners shrink where bubbles of one group touch,
  // and only the last bubble of a group keeps the pointed "tail" corner.
  const near = side ? 'Right' : 'Left'
  return (
    <motion.div
      {...seek}
      layout
      initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 8 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={{ type: 'spring', stiffness: 380, damping: 30 }}
      style={{
        alignSelf: side ? 'flex-end' : 'flex-start',
        transformOrigin: side ? 'right bottom' : 'left bottom',
        maxWidth: '72%',
        padding: '0.5em 0.85em',
        borderRadius: '1.1em',
        [`borderTop${near}Radius`]: prevSame ? '0.35em' : '1.1em',
        [`borderBottom${near}Radius`]: nextSame ? '0.35em' : '0.2em',
        marginTop: prevSame ? '-0.28em' : 0,
        transition: 'border-radius 200ms ease-out',
        background: bg,
        color: fg,
        lineHeight: 1.35,
      }}
    >
      {line.words.length
        ? line.words.map((w, i) => (
            <span key={i} style={{ opacity: !active || i <= wordIndex ? 1 : 0.45, transition: 'opacity 160ms ease-out' }}>
              {w.text}
              {i < line.words.length - 1 ? ' ' : ''}
            </span>
          ))
        : line.text}
    </motion.div>
  )
}

function Thread({ lyrics, track, palette, font, scale, overlay, preview }: ThemeProps) {
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const reduce = useReducedMotion()
  const sides = useMemo(() => computeSides(lyrics.lines), [lyrics])
  const seekLine = useSeekLine(lyrics, preview)
  const upto = lyrics.synced ? lineIndex : lyrics.lines.length - 1
  const visible = lyrics.lines
    .map((line, i) => ({ line, i }))
    .slice(0, upto + 1)
    .filter(({ line }) => !line.gap)
    .slice(-30)

  const initials =
    (track?.title ?? '♪')
      .split(/\s+/)
      .slice(0, 2)
      .map((s) => s[0])
      .join('')
      .toUpperCase() || '♪'
  const fontSize = `calc(min(3.2cqw, 5.4cqh) * ${scale})`
  const border = `1px solid color-mix(in srgb, ${palette.text} 12%, transparent)`

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        containerType: 'size',
        background: palette.bg,
        fontFamily: font,
        color: palette.text,
        textShadow: overlay ? '0 1px 8px rgba(0,0,0,0.5)' : undefined,
      }}
    >
      {/* cq units only resolve against an ANCESTOR container, so sizing lives on this inner wrapper. */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          flexDirection: 'column',
          fontSize,
          // Leave room for the app's auto-hiding 56px top bar at full size.
          paddingTop: preview ? 0 : 'var(--top-bar, 56px)',
        }}
      >
      {/* Header: the song as the contact */}
      <div
        style={{
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          gap: '0.6em',
          padding: preview ? '0.3em 0.8em' : '0.6em 1em',
          fontSize: preview ? '0.7em' : undefined,
          borderBottom: border,
          background: overlay ? `color-mix(in srgb, #000 35%, transparent)` : palette.bg,
        }}
      >
        <div
          style={{
            width: preview ? '1.6em' : '2.2em',
            height: preview ? '1.6em' : '2.2em',
            borderRadius: '50%',
            overflow: 'hidden',
            flexShrink: 0,
            display: 'grid',
            placeItems: 'center',
            background: `color-mix(in srgb, ${palette.accent} 35%, transparent)`,
            fontSize: '0.8em',
            fontWeight: 600,
          }}
        >
          {track?.artUrl ? <img src={track.artUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : initials}
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{track?.title ?? 'Waiting for music'}</div>
          <div style={{ fontSize: '0.75em', color: palette.secondary, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {track?.artist ?? 'offline'}
          </div>
        </div>
      </div>

      {/* Messages, newest at the bottom */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: lyrics.synced ? 'flex-end' : 'flex-start',
          gap: '0.4em',
          padding: '1em',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            alignSelf: 'center',
            fontSize: '0.7em',
            color: palette.secondary,
            padding: '0.2em 0.8em',
            borderRadius: '1em',
            border,
            marginBottom: '0.4em',
          }}
        >
          {lyrics.synced ? 'Now playing' : 'Lyrics (not time-synced)'}
        </div>
        {visible.map(({ line, i }, k) => (
          <Bubble
            key={i}
            line={line}
            prevSame={k > 0 && (sides[visible[k - 1].i] ?? 0) === (sides[i] ?? 0)}
            nextSame={k < visible.length - 1 && (sides[visible[k + 1].i] ?? 0) === (sides[i] ?? 0)}
            side={sides[i] ?? 0}
            active={lyrics.synced && i === lineIndex}
            wordIndex={wordIndex}
            palette={palette}
            reduce={reduce}
            seek={seekLine(i)}
          />
        ))}
        {lyrics.synced && <TypingSlot lyrics={lyrics} lineIndex={lineIndex} sides={sides} palette={palette} />}
      </div>
      </div>
    </div>
  )
}

const thread: ThemeDef = {
  id: 'thread',
  name: 'Thread',
  blurb: 'The song as a chat — every line arrives as a message.',
  font: "'Allo Sharp', system-ui, sans-serif",
  palette: { bg: '#0f0f12', text: '#f4f4f6', highlight: '#ffffff', secondary: '#8b8b96', accent: '#7b5cff' },
  Component: Thread,
}

export default thread
