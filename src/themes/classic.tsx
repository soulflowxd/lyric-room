import { useLayoutEffect, useRef, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { progress, useLyricCursor, useNow } from '../lib/clock'
import { useSeekLine } from '../lib/seekLine'
import type { Line, Palette, ThemeDef, ThemeProps } from '../lib/types'

function Dots({ color, still }: { color: string; still: boolean }) {
  return (
    <span style={{ display: 'inline-flex', gap: '0.35em' }} aria-label="Instrumental">
      {[0, 1, 2].map((i) => (
        <motion.span
          key={i}
          style={{ width: '0.3em', height: '0.3em', borderRadius: '50%', background: color, display: 'inline-block' }}
          animate={still ? { opacity: 0.6 } : { opacity: [0.25, 1, 0.25], scale: [0.85, 1.1, 0.85] }}
          transition={still ? undefined : { duration: 1.6, repeat: Infinity, delay: i * 0.2, ease: 'easeInOut' }}
        />
      ))}
    </span>
  )
}

/** The line being sung, with each word filling left→right as it is sung. */
function ActiveLine({ line, wordIndex, palette, smooth }: { line: Line; wordIndex: number; palette: Palette; smooth: boolean }) {
  const t = useNow(smooth)
  return (
    <>
      {line.words.map((w, i) => {
        let p: number
        if (smooth) p = progress(t, w.start, w.end)
        else p = i <= wordIndex ? 1 : 0
        const pct = Math.round(p * 100)
        return (
          <span
            key={i}
            style={{
              backgroundImage: `linear-gradient(90deg, ${palette.highlight} ${pct}%, ${palette.secondary} ${pct}%)`,
              WebkitBackgroundClip: 'text',
              backgroundClip: 'text',
              color: 'transparent',
            }}
          >
            {w.text}
            {i < line.words.length - 1 ? ' ' : ''}
          </span>
        )
      })}
    </>
  )
}

function Sheet({ lyrics, track, palette, font, scale, preview, overlay }: ThemeProps) {
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const reduce = useReducedMotion()
  const boxRef = useRef<HTMLDivElement>(null)
  const lineRefs = useRef<(HTMLDivElement | null)[]>([])
  const [offset, setOffset] = useState(0)
  const seekLine = useSeekLine(lyrics, preview)

  // Keep the current line about 40% of the way down.
  useLayoutEffect(() => {
    if (!lyrics.synced) return
    const box = boxRef.current
    const el = lineRefs.current[Math.max(0, lineIndex)]
    if (!box || !el) return
    setOffset(box.clientHeight * 0.4 - (el.offsetTop + el.offsetHeight / 2))
  }, [lineIndex, lyrics, scale, font])

  const shadow = overlay ? 'drop-shadow(0 2px 12px rgba(0,0,0,0.75))' : undefined
  const base = 4.2 * scale

  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', background: palette.bg, containerType: 'size', fontFamily: font }}>
      {track?.artUrl && !overlay && (
        <div
          aria-hidden
          style={{
            position: 'absolute',
            inset: '-20%',
            backgroundImage: `url(${track.artUrl})`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            filter: preview ? 'blur(16px) brightness(0.35) saturate(1.3)' : 'blur(64px) brightness(0.35) saturate(1.4)',
          }}
        />
      )}

      {!lyrics.synced ? (
        <div style={{ position: 'absolute', inset: 0, overflowY: preview ? 'hidden' : 'auto', padding: '8cqh 8cqw', filter: shadow }}>
          {lyrics.lines.map((l, i) => (
            <div key={i} style={{ fontSize: `${base * 0.8}cqw`, fontWeight: 700, lineHeight: 1.35, color: palette.text, marginBottom: '1.5cqh' }}>
              {l.text}
            </div>
          ))}
        </div>
      ) : (
        <div ref={boxRef} style={{ position: 'absolute', inset: 0, padding: '0 8cqw', filter: shadow }}>
          <div
            style={{
              transform: `translateY(${offset}px)`,
              transition: reduce ? 'none' : 'transform 600ms cubic-bezier(0.22, 1, 0.36, 1)',
              willChange: 'transform',
            }}
          >
            {lineIndex < 0 && track && (
              <div style={{ color: palette.secondary, fontSize: `${base * 0.6}cqw`, fontWeight: 600, marginBottom: '4cqh' }}>
                {track.title} · {track.artist}
              </div>
            )}
            {lyrics.lines.map((l, i) => {
              const active = i === lineIndex
              const past = i < lineIndex
              return (
                <div
                  key={i}
                  {...seekLine(i)}
                  ref={(el) => {
                    lineRefs.current[i] = el
                  }}
                  style={{
                    fontSize: `${base}cqw`,
                    fontWeight: 800,
                    lineHeight: 1.2,
                    letterSpacing: '-0.01em',
                    padding: '1.2cqh 0',
                    color: past ? palette.secondary : active ? palette.text : palette.secondary,
                    opacity: past ? 0.45 : active ? 1 : 0.75,
                    transform: active ? 'scale(1)' : 'scale(0.97)',
                    transformOrigin: 'left center',
                    transition: reduce ? 'opacity 200ms' : 'opacity 300ms, transform 400ms cubic-bezier(0.22, 1, 0.36, 1)',
                  }}
                >
                  {l.gap ? (
                    <Dots color={active ? palette.highlight : palette.secondary} still={!active || !!reduce || !!preview} />
                  ) : active ? (
                    <ActiveLine line={l} wordIndex={wordIndex} palette={palette} smooth={!preview} />
                  ) : (
                    l.text
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

const classic: ThemeDef = {
  id: 'classic',
  name: 'Sheet',
  blurb: 'The full lyric sheet, scrolling with the song as each word fills in.',
  font: 'Inter Variable',
  palette: {
    bg: '#121214',
    text: 'rgba(255,255,255,0.92)',
    highlight: '#ffffff',
    secondary: 'rgba(255,255,255,0.4)',
    accent: '#ff7a59',
  },
  Component: Sheet,
}

export default classic
