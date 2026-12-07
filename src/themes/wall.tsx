import { useLayoutEffect, useRef, useState } from 'react'
import { useReducedMotion } from '../lib/motion'
import { useLyricCursor } from '../lib/clock'
import { useSeekLine } from '../lib/seekLine'
import type { Line, Palette, ThemeDef, ThemeProps } from '../lib/types'

/**
 * Current line: the highlighter marks only the word being sung right now.
 * Words that share the same start time (sung together, e.g. word-timed lyrics with a
 * stacked syllable/ad-lib) are marked together; otherwise it is always exactly one word.
 */
function ActiveLine({
  line,
  wordIndex,
  palette,
  swipe,
  animate,
}: {
  line: Line
  wordIndex: number
  palette: Palette
  swipe: string
  animate: boolean
}) {
  const current = line.words[wordIndex]
  return (
    <span style={{ color: palette.text }}>
      {line.words.map((w, i) => {
        const on = current !== undefined && w.start === current.start
        return (
          <span key={i}>
            <span
              style={{
                backgroundImage: `linear-gradient(${swipe}, ${swipe})`,
                backgroundRepeat: 'no-repeat',
                backgroundPosition: 'left center',
                backgroundSize: on ? '100% 100%' : '0% 100%',
                transition: animate ? 'background-size 140ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none',
                padding: '0 0.08em',
                margin: '0 -0.08em',
                // Words not reached yet read slightly quieter than sung ones.
                opacity: i > wordIndex ? 0.8 : 1,
              }}
            >
              {w.text}
            </span>
            {i < line.words.length - 1 ? ' ' : ''}
          </span>
        )
      })}
    </span>
  )
}

function Wall({ lyrics, track, palette, font, scale, preview }: ThemeProps) {
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const reduce = useReducedMotion()
  const transparent = palette.bg === 'transparent'
  const boxRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLDivElement>(null)
  const activeRef = useRef<HTMLSpanElement>(null)
  const [offset, setOffset] = useState(0)
  const seekLine = useSeekLine(lyrics, preview)

  // Keep the current line about 40% down the screen.
  useLayoutEffect(() => {
    const measure = () => {
      const box = boxRef.current
      const text = textRef.current
      const el = activeRef.current
      if (!box || !text) return
      if (!el || !lyrics.synced) return setOffset(0)
      const max = Math.max(0, text.scrollHeight - box.clientHeight)
      const want = el.offsetTop - box.clientHeight * 0.4
      setOffset(Math.min(max, Math.max(0, want)))
    }
    measure()
    const ro = new ResizeObserver(measure)
    if (boxRef.current) ro.observe(boxRef.current)
    return () => ro.disconnect()
  }, [lineIndex, lyrics, scale, font])

  const lines = lyrics.lines.filter((l) => !l.gap || lyrics.synced)
  // Over a desktop/visualizer the text is light, so a light swipe would hide it: use a tinted accent instead.
  const swipe = transparent ? `color-mix(in srgb, ${palette.accent} 70%, transparent)` : palette.highlight
  const shadow = transparent ? '0 2px 16px rgba(0,0,0,0.65)' : 'none'

  return (
    <div
      ref={boxRef}
      style={{
        position: 'absolute',
        inset: 0,
        overflow: lyrics.synced ? 'hidden' : 'auto',
        containerType: 'size',
        background: palette.bg,
        color: palette.text,
        fontFamily: font,
      }}
    >
      <div
        ref={textRef}
        style={{
          padding: '4cqh 4cqw',
          fontSize: `${(preview ? 6.4 : 4.6) * scale}cqw`,
          lineHeight: 1.08,
          letterSpacing: '-0.01em',
          textAlign: 'justify',
          hyphens: 'auto',
          textShadow: shadow,
          transform: `translateY(${-offset}px)`,
          transition: reduce || preview ? 'none' : 'transform 700ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        {lyrics.synced && lineIndex < 0 && track && (
          <span style={{ fontStyle: 'italic', color: palette.secondary }}>
            {track.title} — {track.artist}.{' '}
          </span>
        )}
        {lines.map((l, i) => {
          const idx = lyrics.synced ? lyrics.lines.indexOf(l) : i
          if (l.gap) {
            return (
              <span key={idx} style={{ color: palette.secondary }} ref={idx === lineIndex ? activeRef : undefined}>
                {' '}
                ∗ ∗ ∗{' '}
              </span>
            )
          }
          if (lyrics.synced && idx === lineIndex) {
            return (
              <span key={idx} ref={activeRef} {...seekLine(idx)}>
                <ActiveLine line={l} wordIndex={wordIndex} palette={palette} swipe={swipe} animate={!preview && !reduce} />{' '}
              </span>
            )
          }
          const past = lyrics.synced && idx < lineIndex
          return (
            <span key={idx} {...seekLine(idx)} style={{ opacity: past ? 0.55 : 1, transition: reduce ? 'none' : 'opacity 400ms' }}>
              {l.text}{' '}
            </span>
          )
        })}
      </div>
    </div>
  )
}

const wall: ThemeDef = {
  id: 'wall',
  name: 'Text Wall',
  blurb: 'The whole song as one dense page of type, with a highlighter on the word being sung.',
  font: 'Fraunces',
  palette: {
    bg: '#c8f560',
    text: '#1f3dff',
    highlight: '#ffffff',
    secondary: 'rgba(31,61,255,0.5)',
    accent: '#ff4fa3',
  },
  Component: Wall,
}

export default wall
