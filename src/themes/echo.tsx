import { AnimatePresence, motion, useReducedMotion } from '../lib/motion'
import { useLyricCursor } from '../lib/clock'
import type { ThemeDef, ThemeProps } from '../lib/types'

const norm = (w: string) => w.replace(/[^\p{L}\p{N}']/gu, '').toLowerCase()

/** Font size that keeps a word inside ~84% of the width and ~46% of the height. */
function fit(word: string, scale: number) {
  const n = Math.max(2, word.length)
  return `min(${((84 / (n * 0.78)) * scale).toFixed(2)}cqw, ${(46 * scale).toFixed(2)}cqh)`
}

function Dots({ color, still }: { color: string; still: boolean }) {
  return (
    <div style={{ display: 'flex', gap: '3cqw' }} aria-label="Instrumental">
      {[0, 1, 2].map((i) => (
        <motion.div
          key={i}
          style={{ width: '3.2cqw', height: '3.2cqw', background: color }}
          animate={still ? { opacity: 0.7 } : { opacity: [0.25, 1, 0.25], scaleY: [0.6, 1.3, 0.6] }}
          transition={still ? undefined : { duration: 1.2, repeat: Infinity, delay: i * 0.15 }}
        />
      ))}
    </div>
  )
}

function Echo({ lyrics, track, palette, font, scale, preview }: ThemeProps) {
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const reduce = useReducedMotion()
  const transparent = palette.bg === 'transparent'
  const line = lyrics.lines[lineIndex]
  const word = line && !line.gap ? line.words[Math.max(0, wordIndex)] : undefined

  const base: React.CSSProperties = {
    position: 'absolute',
    inset: 0,
    overflow: 'hidden',
    containerType: 'size',
    background: palette.bg,
    color: palette.text,
    fontFamily: font,
    display: 'grid',
    placeItems: 'center',
  }
  const shadow = transparent ? '0 4px 24px rgba(0,0,0,0.75)' : 'none'

  if (!lyrics.synced) {
    return (
      <div style={{ ...base, placeItems: 'start center', overflow: 'auto' }}>
        <div style={{ padding: '6cqh 8cqw', fontSize: `${4 * scale}cqw`, lineHeight: 1.15, textShadow: shadow }}>
          {lyrics.lines.map((l, i) => (
            <div key={i}>{l.text}</div>
          ))}
        </div>
      </div>
    )
  }

  if (lineIndex < 0) {
    return (
      <div style={base}>
        <div style={{ textAlign: 'center', padding: '0 8cqw', textShadow: shadow }}>
          <div style={{ fontSize: fit(track?.title ?? '…', scale * 0.7), lineHeight: 0.95 }}>{track?.title ?? '…'}</div>
          <div style={{ fontSize: `${2.6 * scale}cqw`, color: palette.secondary, marginTop: '2cqh' }}>{track?.artist}</div>
        </div>
      </div>
    )
  }

  if (!word) {
    return (
      <div style={base}>
        <Dots color={palette.text} still={!!(reduce || preview)} />
      </div>
    )
  }

  // Repeated words in a line get extra echoes.
  const target = norm(word.text)
  const repeats = line.words.slice(0, wordIndex + 1).filter((w) => norm(w.text) === target).length - 1
  const echoes = preview ? 2 : Math.min(5, 3 + repeats)
  const before = line.words.slice(Math.max(0, wordIndex - 2), Math.max(0, wordIndex))
  const size = fit(word.text, scale)
  const key = `${lineIndex}-${wordIndex}`

  return (
    <div style={base}>
      <div style={{ display: 'grid', placeItems: 'center', gap: '2cqh' }}>
        <div
          style={{
            minHeight: `${4 * scale}cqw`,
            fontSize: `${3.2 * scale}cqw`,
            color: palette.secondary,
            letterSpacing: '0.02em',
            textShadow: shadow,
          }}
        >
          {/* Fades with each new line rather than blanking out at once. */}
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={lineIndex}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reduce ? 0 : 0.12 }}
            >
              {before.map((w) => w.text).join(' ')}
            </motion.div>
          </AnimatePresence>
        </div>

        <AnimatePresence mode="popLayout" initial={false}>
          <motion.div
            key={key}
            style={{ position: 'relative', fontSize: size, lineHeight: 0.9, whiteSpace: 'nowrap', letterSpacing: '-0.02em' }}
            initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 1.08, skewX: -10 }}
            animate={{ opacity: 1, scale: 1, skewX: 0 }}
            exit={{ opacity: 0, transition: { duration: 0.06 } }}
            transition={reduce ? { duration: 0.1 } : { type: 'spring', stiffness: 700, damping: 26, mass: 0.5 }}
          >
            {/* Ghost copies trail down-right, outlined and fading. */}
            {Array.from({ length: echoes }, (_, k) => {
              const i = echoes - k
              return (
                <motion.span
                  key={i}
                  aria-hidden
                  style={{
                    position: 'absolute',
                    inset: 0,
                    color: 'transparent',
                    WebkitTextStroke: `0.02em ${palette.text}`,
                    opacity: 0.55 / i,
                  }}
                  initial={reduce ? false : { x: 0, y: 0 }}
                  animate={{ x: `${i * 0.06}em`, y: `${i * 0.05}em`, scale: 1 - i * 0.03 }}
                  transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 260, damping: 18, delay: i * 0.02 }}
                >
                  {word.text}
                </motion.span>
              )
            })}
            <span style={{ position: 'relative', textShadow: shadow }}>{word.text}</span>
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  )
}

const echo: ThemeDef = {
  id: 'echo',
  name: 'Echo',
  blurb: 'One heavy word at a time, trailed by outlined echoes that stack up on repeats.',
  font: 'Archivo Black',
  palette: {
    bg: '#0b0b0d',
    text: '#ffe14a',
    highlight: '#ffffff',
    secondary: 'rgba(255,225,74,0.5)',
    accent: '#ff5a36',
  },
  Component: Echo,
}

export default echo
