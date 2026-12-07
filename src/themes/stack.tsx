import { AnimatePresence, motion, useReducedMotion } from '../lib/motion'
import { PopEmoji } from '../components/PopEmoji'
import { useLyricCursor } from '../lib/clock'
import { lineEmoji } from '../lib/emoji'
import { Fit, fitSize } from '../lib/fitText'
import { useSeekLine } from '../lib/seekLine'
import type { ThemeDef, ThemeProps, Word } from '../lib/types'

const lower = (w: string) => w.toLowerCase()

/** Rows of 2–3 words: break early when a row gets long. */
function rows(words: Word[]): Word[][] {
  const out: Word[][] = []
  let row: Word[] = []
  let chars = 0
  for (const w of words) {
    if (row.length && (row.length >= 3 || chars + w.text.length > 14)) {
      out.push(row)
      row = []
      chars = 0
    }
    row.push(w)
    chars += w.text.length + 1
  }
  if (row.length) out.push(row)
  return out
}

function Stack({ lyrics, track, palette, font, scale, preview }: ThemeProps) {
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const reduce = useReducedMotion()
  const transparent = palette.bg === 'transparent'
  const line = lyrics.lines[lineIndex]
  const prevIndex = lyrics.lines.findLastIndex((l, i) => i < lineIndex && !l.gap)
  const prev = lyrics.lines[prevIndex]
  const seekLine = useSeekLine(lyrics, preview)

  // Strong soft shadow so it reads over any visualizer.
  const shadow = transparent
    ? '0 2px 8px rgba(0,0,0,0.55), 0 8px 40px rgba(0,0,0,0.6)'
    : '0 2px 24px rgba(0,0,0,0.35)'

  const base: React.CSSProperties = {
    position: 'absolute',
    inset: 0,
    overflow: 'hidden',
    containerType: 'size',
    background: palette.bg,
    color: palette.text,
    fontFamily: font,
    fontWeight: 800,
    textShadow: shadow,
    display: 'grid',
    placeItems: 'center',
    textAlign: 'center',
  }

  if (!lyrics.synced) {
    return (
      <div style={{ ...base, placeItems: 'start center', overflow: 'auto' }}>
        <div style={{ padding: '8cqh 8cqw', fontSize: `${3.6 * scale}cqw`, lineHeight: 1.2 }}>
          {lyrics.lines.map((l, i) => (
            <div key={i}>{lower(l.text)}</div>
          ))}
        </div>
      </div>
    )
  }

  let body: React.ReactNode
  if (lineIndex < 0) {
    body = (
      <motion.div key="intro" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
        <div style={{ fontSize: fitSize(`${7 * scale}cqw`), lineHeight: 1, whiteSpace: 'nowrap' }}>{lower(track?.title ?? '')}</div>
        <div style={{ fontSize: fitSize(`${2.4 * scale}cqw`), fontWeight: 500, color: palette.secondary, marginTop: fitSize('2cqh'), whiteSpace: 'nowrap' }}>
          {track?.artist}
        </div>
      </motion.div>
    )
  } else if (!line || line.gap) {
    body = (
      <motion.div key={`gap-${lineIndex}`} style={{ display: 'flex', gap: '2.4cqw' }} exit={{ opacity: 0 }} aria-label="Instrumental">
        {[0, 1, 2].map((i) => (
          <motion.div
            key={i}
            style={{ width: '1.6cqw', height: '1.6cqw', borderRadius: '50%', background: palette.text, boxShadow: shadow }}
            animate={reduce || preview ? { opacity: 0.7 } : { opacity: [0.3, 1, 0.3], y: [0, -8, 0] }}
            transition={reduce || preview ? undefined : { duration: 1.3, repeat: Infinity, delay: i * 0.16 }}
          />
        ))}
      </motion.div>
    )
  } else {
    const shown = line.words.slice(0, Math.max(1, wordIndex + 1))
    const all = rows(line.words)
    const emo = lineEmoji(line.words)
    // Desired size from a rough character estimate (emoji ~1.5 chars). <Fit> then measures the
    // real rendered line, including every emoji, and shrinks it so it never leaves the window.
    let longest = 4
    for (let r = 0, j = 0; r < all.length; r++) {
      let n = -1
      for (const w of all[r]) n += w.text.length + 1 + (emo.has(j++) ? 1.5 : 0)
      longest = Math.max(longest, n)
    }
    const size = fitSize(`min(${((86 / (longest * 0.56)) * scale).toFixed(2)}cqw, ${(18 * scale).toFixed(2)}cqh)`)
    // Invisible copy of the whole line (all words + emoji) fixes the measured size for the line,
    // so the text doesn't resize as words appear.
    let g = 0
    const ghost = (
      <div aria-hidden style={{ gridArea: '1 / 1', visibility: 'hidden' }}>
        {all.map((r, ri) => (
          <div key={ri} style={{ whiteSpace: 'nowrap', minHeight: '1em' }}>
            {r.map((w) => {
              const e = emo.get(g++)
              return (
                <span key={g} style={{ display: 'inline-block', marginRight: '0.24em' }}>
                  {e?.before && (
                    <>
                      <PopEmoji char={e.char} animate={false} />{' '}
                    </>
                  )}
                  {lower(w.text)}
                  {e && !e.before && (
                    <>
                      {' '}
                      <PopEmoji char={e.char} animate={false} />
                    </>
                  )}
                </span>
              )
            })}
          </div>
        ))}
      </div>
    )
    let i = 0
    body = (
      <motion.div
        key={`line-${lineIndex}`}
        {...seekLine(lineIndex)}
        exit={reduce ? { opacity: 0 } : { opacity: 0, y: -16, transition: { duration: 0.18 } }}
        style={{ display: 'grid', fontSize: size, lineHeight: 1, letterSpacing: '-0.03em' }}
      >
        {ghost}
        <div style={{ gridArea: '1 / 1' }}>
        {all.map((r, ri) => (
          <div key={ri} style={{ whiteSpace: 'nowrap', minHeight: '1em' }}>
            {r.map((w) => {
              const idx = i++
              if (idx >= shown.length) return null
              // Emoji only once the word has actually started (idx <= wordIndex).
              const e = idx <= wordIndex ? emo.get(idx) : undefined
              return (
                <motion.span
                  key={idx}
                  style={{ display: 'inline-block', marginRight: '0.24em' }}
                  initial={reduce ? { opacity: 0 } : { opacity: 0, y: 16, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={reduce ? { duration: 0.12 } : { type: 'spring', stiffness: 520, damping: 30, mass: 0.6 }}
                >
                  {e?.before && (
                    <>
                      <PopEmoji char={e.char} animate={!preview} />{' '}
                    </>
                  )}
                  {lower(w.text)}
                  {e && !e.before && (
                    <>
                      {' '}
                      <PopEmoji char={e.char} animate={!preview} />
                    </>
                  )}
                </motion.span>
              )
            })}
          </div>
        ))}
        </div>
      </motion.div>
    )
  }

  return (
    <div style={base}>
      {/* Fit measures the real rendered line and shrinks it to stay inside the window (6% margins,
          top bar kept clear); the previous-line caption sits above it and wraps (max 2 lines). */}
      <Fit
        padTop={preview ? '6cqh' : 'calc(var(--top-bar, 56px) + 2cqh)'}
        padX="6cqw"
        padBottom="6cqh"
        gap={0}
        headroom={1.04}
        above={
          preview ? undefined : (
            <div
              {...seekLine(prevIndex)}
              style={{
                minHeight: `${2.4 * scale}cqw`,
                marginBottom: '3cqh',
                fontSize: `${2 * scale}cqw`,
                lineHeight: 1.2,
                fontWeight: 600,
                color: palette.secondary,
                opacity: 0.8,
                overflowWrap: 'anywhere',
                display: '-webkit-box',
                WebkitBoxOrient: 'vertical',
                WebkitLineClamp: 2,
                overflow: 'hidden',
              }}
            >
              {lineIndex >= 0 && prev ? lower(prev.text) : ''}
            </div>
          )
        }
      >
        <AnimatePresence mode="wait" initial={false}>
          {body}
        </AnimatePresence>
      </Fit>
    </div>
  )
}

const stack: ThemeDef = {
  id: 'stack',
  name: 'Stack',
  blurb: 'Bold lowercase words that rise into place one by one. Made to sit on top of visualizers.',
  font: 'Allo Sharp',
  palette: {
    bg: '#08080c',
    text: '#ffffff',
    highlight: '#ffffff',
    secondary: 'rgba(255,255,255,0.5)',
    accent: '#8b7bff',
  },
  Component: Stack,
}

export default stack
