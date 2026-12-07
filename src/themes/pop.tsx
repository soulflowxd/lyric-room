import { AnimatePresence, motion, useReducedMotion } from '../lib/motion'
import { useMemo } from 'react'
import { PopEmoji } from '../components/PopEmoji'
import { useLyricCursor } from '../lib/clock'
import { lineEmoji, type WordEmoji } from '../lib/emoji'
import type { ThemeDef, ThemeProps } from '../lib/types'

const clean = (w: string) => w.replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}'!?]+$/gu, '').toLowerCase() || w

/** Font size that keeps a word (plus `extra` chars, e.g. an emoji) inside ~88% of the width and ~62% of the height. */
function fit(word: string, scale: number, extra = 0) {
  const n = Math.max(2, word.length + extra)
  return `min(${((88 / (n * 0.74)) * scale).toFixed(2)}cqw, ${(62 * scale).toFixed(2)}cqh)`
}

function Pop({ lyrics, track, palette, font, scale, preview, overlay }: ThemeProps) {
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const reduce = useReducedMotion()
  const transparent = palette.bg === 'transparent'

  // Colour duos rotate on every new line.
  const pairs: [string, string][] = transparent
    ? [
        ['transparent', palette.text],
        ['transparent', palette.highlight],
        ['transparent', palette.accent],
      ]
    : [
        [palette.bg, palette.text],
        [palette.accent, palette.bg],
        [palette.text, palette.highlight],
        [palette.highlight, palette.text],
      ]
  const [bg, fg] = pairs[Math.max(0, lineIndex) % pairs.length]

  const line = lyrics.lines[lineIndex]
  const word = line?.words[wordIndex] ?? (line && !line.gap ? line.words[0] : undefined)
  const emo = useMemo(() => (line && !line.gap ? lineEmoji(line.words) : new Map<number, WordEmoji>()), [line])
  const next = line?.words[wordIndex + 1] ?? lyrics.lines.slice(lineIndex + 1).find((l) => !l.gap)?.words[0]

  const shadow = overlay ? '0 4px 32px rgba(0,0,0,0.7), 0 1px 4px rgba(0,0,0,0.6)' : 'none'

  let content: React.ReactNode
  let key: string
  if (!lyrics.synced) {
    key = 'plain'
    content = (
      <div style={{ fontSize: `${6 * scale}cqw`, lineHeight: 1.05, textAlign: 'center', padding: '0 8cqw' }}>
        {track?.title ?? lyrics.lines[0]?.text}
        <div style={{ fontSize: '0.35em', opacity: 0.6, marginTop: '0.5em' }}>no synced lyrics</div>
      </div>
    )
  } else if (lineIndex < 0) {
    key = 'intro'
    content = (
      <div style={{ textAlign: 'center', padding: '0 8cqw' }}>
        <div style={{ fontSize: fit(track?.title ?? '', scale * 0.6), lineHeight: 1 }}>{clean(track?.title ?? '…')}</div>
        <div style={{ fontSize: `${3 * scale}cqw`, opacity: 0.6, marginTop: '2cqh' }}>{track?.artist}</div>
      </div>
    )
  } else if (line?.gap || !word) {
    key = `gap-${lineIndex}`
    content = (
      <div style={{ display: 'flex', gap: '4cqw' }} aria-label="Instrumental">
        {[0, 1, 2].map((i) => (
          <motion.div
            key={i}
            style={{ width: '5cqw', height: '5cqw', borderRadius: '50%', background: fg }}
            animate={reduce || preview ? { opacity: 0.7 } : { opacity: [0.3, 1, 0.3], scale: [0.8, 1.1, 0.8] }}
            transition={reduce || preview ? undefined : { duration: 1.4, repeat: Infinity, delay: i * 0.18 }}
          />
        ))}
      </div>
    )
  } else {
    const txt = clean(word.text)
    key = `${lineIndex}-${wordIndex}`
    // Only once the word has started (wordIndex >= 0); the emoji sits beside the giant word.
    const e = wordIndex >= 0 ? emo.get(wordIndex) : undefined
    content = (
      <div style={{ fontSize: fit(txt, scale, e ? 1.1 : 0), lineHeight: 0.9, letterSpacing: '-0.03em', whiteSpace: 'nowrap' }}>
        {e?.before && (
          <>
            <PopEmoji char={e.char} animate={!preview} size="0.8em" delay={0.06} />{' '}
          </>
        )}
        {txt}
        {e && !e.before && (
          <>
            {' '}
            <PopEmoji char={e.char} animate={!preview} size="0.8em" delay={0.06} />
          </>
        )}
      </div>
    )
  }

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        containerType: 'size',
        background: bg,
        color: fg,
        fontFamily: font,
        textShadow: shadow,
        transition: reduce ? 'none' : 'background-color 220ms ease, color 220ms ease',
        display: 'grid',
        placeItems: 'center',
      }}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.div
          key={key}
          initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.97 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.08 } }}
          transition={reduce ? { duration: 0.12 } : { type: 'spring', stiffness: 600, damping: 32, mass: 0.6 }}
          style={{ gridArea: '1 / 1' }}
        >
          {content}
        </motion.div>
      </AnimatePresence>

      {lyrics.synced && next && !line?.gap && lineIndex >= 0 && !preview && (
        <div
          style={{
            position: 'absolute',
            bottom: '6cqh',
            left: 0,
            right: 0,
            textAlign: 'center',
            fontSize: `${2.4 * scale}cqw`,
            opacity: 0.45,
          }}
        >
          {/* The hint crossfades when the next word changes instead of swapping in one frame. */}
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div
              key={clean(next.text)}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reduce ? 0 : 0.15 }}
            >
              {clean(next.text)}
            </motion.div>
          </AnimatePresence>
        </div>
      )}
    </div>
  )
}

const pop: ThemeDef = {
  id: 'pop',
  name: 'Pop',
  blurb: 'One giant word at a time on a bold colour block that flips every line.',
  font: 'Archivo Black',
  palette: {
    bg: '#c9f03b',
    text: '#1c1f8f',
    highlight: '#ff4fa3',
    secondary: 'rgba(28,31,143,0.55)',
    accent: '#2b2be6',
  },
  Component: Pop,
}

export default pop
