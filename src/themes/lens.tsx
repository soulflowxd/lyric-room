import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from '../lib/motion'
import { useLyricCursor } from '../lib/clock'
import type { ThemeDef, ThemeProps } from '../lib/types'

type FlatWord = { text: string; line: number }

function useHeight(ref: React.RefObject<HTMLDivElement | null>) {
  const [h, setH] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setH(el.clientHeight))
    ro.observe(el)
    setH(el.clientHeight)
    return () => ro.disconnect()
  }, [ref])
  return h
}

/** Visual state for a word at a given distance from the lens centre. */
function lensState(rel: number, h: number, reduce: boolean) {
  const step = h * 0.24
  if (reduce) return { y: rel * step, scaleX: 1, scaleY: 1, opacity: rel === 0 ? 1 : Math.abs(rel) === 1 ? 0.4 : 0, filter: 'blur(0px)' }
  const a = Math.abs(rel)
  if (a === 0) return { y: 0, scaleX: 1, scaleY: 1, opacity: 1, filter: 'blur(0px)' }
  if (a === 1) return { y: rel * step, scaleX: 0.62, scaleY: 0.4, opacity: 0.5, filter: 'blur(1.5px)' }
  return { y: rel * step * 1.45, scaleX: 0.4, scaleY: 0.2, opacity: 0, filter: 'blur(4px)' }
}

function Lens({ lyrics, track, palette, font, scale, preview, overlay }: ThemeProps) {
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const reduce = !!useReducedMotion()
  const rootRef = useRef<HTMLDivElement>(null)
  const h = useHeight(rootRef)

  // All words in song order, plus where each line starts in that list.
  const { words, lineStart } = useMemo(() => {
    const words: FlatWord[] = []
    const lineStart: number[] = []
    lyrics.lines.forEach((l, li) => {
      lineStart.push(words.length)
      l.words.forEach((w) => words.push({ text: w.text, line: li }))
    })
    return { words, lineStart }
  }, [lyrics])

  const line = lyrics.lines[lineIndex]
  const g = lyrics.synced && lineIndex >= 0 ? lineStart[lineIndex] + Math.max(0, wordIndex) : 0
  const inGap = lyrics.synced && !!line?.gap
  const intro = lyrics.synced && lineIndex < 0

  const longest = Math.max(4, words[g]?.text.length ?? 4)
  const fontSize = `min(${((86 / (longest * 0.6)) * scale).toFixed(2)}cqw, ${(22 * scale).toFixed(2)}cqh)`

  const window: number[] = []
  if (!inGap && !intro) for (let i = g - 2; i <= g + 2; i++) if (i >= 0 && i < words.length) window.push(i)

  const transparent = palette.bg === 'transparent'

  return (
    <div
      ref={rootRef}
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        containerType: 'size',
        background: palette.bg,
        fontFamily: font,
        color: palette.text,
        textShadow: overlay ? '0 2px 16px rgba(0,0,0,0.7)' : 'none',
      }}
    >
      {!transparent && (
        <div
          aria-hidden
          style={{
            position: 'absolute',
            inset: 0,
            background: `radial-gradient(ellipse 45% 30% at 50% 50%, color-mix(in srgb, ${palette.accent} 28%, transparent), transparent 70%)`,
          }}
        />
      )}

      {(inGap || intro) && (
        <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', textAlign: 'center' }}>
          {intro ? (
            <div>
              <div style={{ fontSize: `${6 * scale}cqw`, fontWeight: 700, color: palette.text }}>{track?.title ?? ''}</div>
              <div style={{ fontSize: `${3 * scale}cqw`, color: palette.secondary, marginTop: '1cqh' }}>{track?.artist ?? ''}</div>
            </div>
          ) : (
            <div style={{ display: 'flex', gap: '3cqw' }} aria-label="Instrumental">
              {[0, 1, 2].map((i) => (
                <motion.div
                  key={i}
                  style={{ width: '2.4cqw', height: '2.4cqw', borderRadius: '50%', background: palette.secondary }}
                  animate={reduce || preview ? { opacity: 0.7 } : { opacity: [0.3, 1, 0.3], scale: [0.8, 1.15, 0.8] }}
                  transition={reduce || preview ? undefined : { duration: 1.5, repeat: Infinity, delay: i * 0.2 }}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {!lyrics.synced ? (
        <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', padding: '0 8cqw', textAlign: 'center' }}>
          <div style={{ fontSize: `${5 * scale}cqw`, fontWeight: 700, lineHeight: 1.2 }}>
            {lyrics.lines.slice(0, 3).map((l, i) => (
              <div key={i} style={{ opacity: i === 1 ? 1 : 0.45, transform: i === 1 ? 'none' : 'scaleY(0.7)' }}>
                {l.text}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <AnimatePresence initial={false}>
          {window.map((i) => {
            const rel = i - g
            const s = lensState(rel, h, reduce)
            const enter = lensState(rel > 0 ? 2 : -2, h, reduce)
            return (
              <motion.div
                key={i}
                initial={{ ...enter, opacity: 0 }}
                animate={s}
                exit={{ ...lensState(-2, h, reduce), opacity: 0 }}
                transition={reduce ? { duration: 0.15 } : { type: 'spring', stiffness: 380, damping: 34, mass: 0.7 }}
                style={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  top: '50%',
                  marginTop: '-0.6em',
                  textAlign: 'center',
                  fontSize,
                  fontWeight: 700,
                  lineHeight: 1.2,
                  letterSpacing: '-0.02em',
                  whiteSpace: 'nowrap',
                  color: rel === 0 ? palette.highlight : palette.secondary,
                }}
              >
                {words[i].text}
              </motion.div>
            )
          })}
        </AnimatePresence>
      )}
    </div>
  )
}

const lens: ThemeDef = {
  id: 'lens',
  name: 'Lens',
  blurb: 'Three stacked words; the one being sung swells under a lens.',
  font: 'Space Grotesk Variable',
  palette: {
    bg: '#0b0b10',
    text: '#f4f4f6',
    highlight: '#ffffff',
    secondary: 'rgba(244,244,246,0.5)',
    accent: '#7c5cff',
  },
  Component: Lens,
}

export default lens
