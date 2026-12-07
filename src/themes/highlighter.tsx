import { AnimatePresence, motion, useReducedMotion } from '../lib/motion'
import { useLyricCursor } from '../lib/clock'
import { useSeekLine } from '../lib/seekLine'
import type { Line, ThemeDef, ThemeProps } from '../lib/types'

/** Lines shown around the current one. */
const BEFORE = 2
const AFTER = 2

/**
 * Highlighter: a short, centred paragraph of small bold lyrics. The word being sung jumps out
 * big on a marker stripe, and the paragraph slides up with a quick motion blur on every new line.
 */
function Highlighter({ lyrics, track, palette, font, scale, preview, overlay, compact }: ThemeProps) {
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const reduce = useReducedMotion()
  const seekLine = useSeekLine(lyrics, preview)
  const still = reduce || preview

  // Small cards get a slightly bigger paragraph so it stays readable.
  const base = (compact || preview ? 4.4 : 3.2) * scale
  const ink = palette.text
  // Over the desktop (overlay) the lyrics need a halo to read on any wallpaper.
  const halo = overlay ? '0 0 12px rgba(255,255,255,0.9), 0 1px 2px rgba(255,255,255,0.9)' : 'none'

  const lines = lyrics.lines
  const current = lyrics.synced ? lineIndex : -1

  // A neighbour line: blurred and faded, the further from the current line the more so.
  const neighbour = (l: Line, i: number) => {
    const dist = Math.abs(i - current)
    return (
      <div
        key={i}
        {...seekLine(i)}
        style={{
          color: palette.secondary,
          filter: still ? undefined : `blur(${0.4 + dist * 0.5}px)`,
          opacity: 1 - dist * 0.2,
        }}
      >
        {l.gap ? '• • •' : l.text}
      </div>
    )
  }

  const marker = (text: string, key: string) => (
    <motion.span
      key={key}
      initial={still ? { opacity: 0 } : { opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={still ? { duration: 0.1 } : { type: 'spring', stiffness: 700, damping: 30, mass: 0.5 }}
      style={{
        display: 'inline-block',
        margin: '0 0.25em',
        padding: '0.02em 0.16em',
        fontSize: '2.2em',
        lineHeight: 1,
        fontWeight: 800,
        fontStyle: 'italic',
        letterSpacing: '-0.02em',
        verticalAlign: 'middle',
        color: ink,
        background: palette.highlight,
        borderRadius: '0.08em',
        textShadow: 'none',
      }}
    >
      {text}
    </motion.span>
  )

  let body: React.ReactNode
  let key: string
  if (!lyrics.synced) {
    // Plain lyrics: the opening lines as a static paragraph.
    key = 'plain'
    body = (
      <>
        {lines.slice(0, 8).map((l, i) => (
          <div key={i} style={{ color: ink }}>
            {l.text}
          </div>
        ))}
        <div style={{ color: palette.secondary, fontSize: '0.7em', paddingTop: '1em' }}>not time-synced</div>
      </>
    )
  } else if (current < 0) {
    key = 'intro'
    body = (
      <>
        <div>{marker(track?.title ?? '…', 'title')}</div>
        <div style={{ color: palette.secondary, paddingTop: '0.5em' }}>{track?.artist}</div>
      </>
    )
  } else {
    key = String(current)
    const line = lines[current]
    const from = Math.max(0, current - BEFORE)
    const to = Math.min(lines.length, current + AFTER + 1)
    body = (
      <>
        {lines.slice(from, current).map((l, k) => neighbour(l, from + k))}
        <div {...seekLine(current)} style={{ color: ink, padding: '0.3em 0' }}>
          {line.gap ? (
            <span aria-label="Instrumental" style={{ color: palette.secondary }}>
              • • •
            </span>
          ) : (
            line.words.map((w, i) =>
              i === wordIndex ? (
                marker(w.text, `${current}-${i}`)
              ) : (
                <span key={i} style={{ color: i < wordIndex ? ink : palette.secondary }}>
                  {w.text}{' '}
                </span>
              ),
            )
          )}
        </div>
        {lines.slice(current + 1, to).map((l, k) => neighbour(l, current + 1 + k))}
      </>
    )
  }

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        containerType: 'size',
        background: palette.bg,
        fontFamily: font,
        display: 'grid',
        placeItems: 'center',
        paddingTop: compact || preview ? 0 : 'var(--top-bar, 56px)',
      }}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.div
          key={key}
          // A new line arrives from below with a short vertical smear, like a fast scroll.
          initial={still ? { opacity: 0 } : { opacity: 0, y: '4cqh', filter: 'blur(6px)' }}
          animate={still ? { opacity: 1 } : { opacity: 1, y: 0, filter: 'blur(0px)' }}
          exit={still ? { opacity: 0 } : { opacity: 0, y: '-4cqh', filter: 'blur(6px)', transition: { duration: 0.14 } }}
          transition={still ? { duration: 0.12 } : { type: 'spring', stiffness: 380, damping: 34, mass: 0.7 }}
          style={{
            gridArea: '1 / 1',
            maxWidth: '84cqw',
            textAlign: 'center',
            fontSize: `${base}cqw`,
            fontWeight: 800,
            lineHeight: 1.35,
            letterSpacing: '-0.01em',
            textShadow: halo,
          }}
        >
          {body}
        </motion.div>
      </AnimatePresence>
    </div>
  )
}

const highlighter: ThemeDef = {
  id: 'highlighter',
  name: 'Highlighter',
  blurb: 'A small bold paragraph; the word being sung jumps out big on a yellow marker.',
  font: "'Bricolage Grotesque Variable', system-ui, sans-serif",
  palette: {
    bg: '#e4e2f4',
    text: '#1b2296',
    highlight: '#f3e03a',
    secondary: 'rgba(27,34,150,0.5)',
    accent: '#3a43d6',
  },
  Component: Highlighter,
}

export default highlighter
