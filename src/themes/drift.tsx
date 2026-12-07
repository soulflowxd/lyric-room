import { AnimatePresence, motion, useReducedMotion } from '../lib/motion'
import { useEffect, useRef } from 'react'
import { useLyricCursor } from '../lib/clock'
import { useSeekLine } from '../lib/seekLine'
import type { Line, ThemeDef, ThemeProps } from '../lib/types'

const sizeFactor = (text: string) => (text.length > 40 ? 0.6 : text.length > 24 ? 0.78 : 1)

function lastSungLine(lines: Line[], before: number): number {
  for (let i = before - 1; i >= 0; i--) if (!lines[i].gap) return i
  return -1
}

function Drift({ lyrics, track, palette, font, scale, preview, overlay }: ThemeProps) {
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const seekLine = useSeekLine(lyrics, preview)
  const reduce = useReducedMotion()
  const wallRef = useRef<HTMLDivElement>(null)
  const still = preview || !!reduce

  // Drive the wall's slow 3D drift straight on the DOM node — no React re-render per frame.
  useEffect(() => {
    const wall = wallRef.current
    if (!wall) return
    if (still) {
      wall.style.transform = 'rotateX(6deg) rotateY(-8deg)'
      return
    }
    let raf = 0
    const tick = () => {
      const t = performance.now() / 1000
      wall.style.transform = `rotateX(${4 + Math.sin(t / 3.1) * 7}deg) rotateY(${Math.sin(t / 4.3) * 11}deg) rotateZ(${Math.sin(t / 6.7) * 1.5}deg)`
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [still])

  const line = lyrics.lines[lineIndex]
  const ghostIndex = lastSungLine(lyrics.lines, lineIndex)
  const ghost = lyrics.lines[ghostIndex]
  const shadow = overlay ? '0 3px 18px rgba(0,0,0,0.7)' : undefined
  const big = (text: string) => `calc(min(9cqw, 15cqh) * ${scale} * ${sizeFactor(text)})`

  const root = {
    position: 'absolute',
    inset: 0,
    overflow: 'hidden',
    containerType: 'size',
    background: palette.bg,
    fontFamily: font,
    color: palette.text,
    textShadow: shadow,
    perspective: preview ? '600px' : '1200px',
  } as const

  if (!lyrics.synced) {
    return (
      <div style={{ ...root, display: 'flex', flexDirection: 'column', gap: '1.6cqh', padding: '6cqh 8cqw' }}>
        {lyrics.lines.map((l, i) => (
          <div key={i} style={{ fontWeight: 800, fontSize: `calc(min(4cqw, 7cqh) * ${scale})`, lineHeight: 1.1 }}>
            {l.text}
          </div>
        ))}
      </div>
    )
  }

  return (
    <div style={root}>
      <div
        ref={wallRef}
        style={{
          position: 'absolute',
          inset: '8cqh 8cqw',
          transformStyle: 'preserve-3d',
          display: 'grid',
          placeItems: 'center',
        }}
      >
        {/* Previous line: small and faded at the top of the wall, set back in depth so it never collides with the current line. */}
        <AnimatePresence>
          {ghost && line && !line.gap && (
            <motion.div
              key={`ghost-${ghostIndex}`}
              {...seekLine(ghostIndex)}
              initial={{ opacity: 0 }}
              animate={{ opacity: 0.22 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.4 }}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                right: 0,
                textAlign: 'center',
                fontWeight: 700,
                lineHeight: 1.1,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                fontSize: `calc(min(3.2cqw, 5.5cqh) * ${scale})`,
                color: palette.secondary,
                transform: still ? undefined : 'translateZ(-160px)',
              }}
            >
              {ghost.text}
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {lineIndex === -1 && (
            <motion.div key="intro" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.08 } }} style={{ position: 'absolute', textAlign: 'center' }}>
              <div style={{ fontWeight: 800, fontSize: big(track?.title ?? 'Waiting'), lineHeight: 1 }}>{track?.title ?? 'Waiting for music'}</div>
              <div style={{ color: palette.secondary, fontSize: `calc(min(3cqw, 5cqh) * ${scale})`, marginTop: '2cqh' }}>{track?.artist}</div>
            </motion.div>
          )}

          {line?.gap && (
            <motion.div
              key={`gap-${lineIndex}`}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, transition: { duration: 0.08 } }}
              style={{ position: 'absolute', display: 'flex', gap: '3cqw' }}
            >
              {[0, 1, 2].map((i) => (
                <motion.span
                  key={i}
                  animate={reduce ? { opacity: 0.5 } : { opacity: [0.2, 1, 0.2], scale: [0.97, 1, 0.97] }}
                  transition={{ duration: 1.8, repeat: Infinity, delay: i * 0.3 }}
                  style={{ width: '2.4cqmin', height: '2.4cqmin', borderRadius: '50%', background: palette.highlight, display: 'block' }}
                />
              ))}
            </motion.div>
          )}

          {line && !line.gap && (
            <motion.div
              key={`line-${lineIndex}`}
              /* No exit animation: the old line is removed at once so it never overlaps the incoming one
                 (it reappears as the small ghost at the top). */
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                transformStyle: 'preserve-3d',
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'center',
                columnGap: '0.25em',
                rowGap: '0.05em',
                textAlign: 'center',
                fontWeight: 800,
                lineHeight: 1,
                letterSpacing: '-0.02em',
                fontSize: big(line.text),
              }}
            >
              {line.words.map((w, i) => {
                const sung = i <= wordIndex
                const current = i === wordIndex
                return (
                  <motion.span
                    key={i}
                    initial={false}
                    animate={
                      sung
                        ? { opacity: 1, z: 0, scale: 1 }
                        : reduce
                          ? { opacity: 0, z: 0, scale: 1 }
                          : { opacity: 0, z: 160, scale: 0.97 }
                    }
                    transition={{ type: 'spring', stiffness: 260, damping: 24 }}
                    style={{ display: 'inline-block', color: current ? palette.highlight : palette.text }}
                  >
                    {w.text}
                  </motion.span>
                )
              })}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  )
}

const drift: ThemeDef = {
  id: 'drift',
  name: 'Drift',
  blurb: 'Words land one by one on a wall drifting in 3D.',
  font: "'Bricolage Grotesque Variable', system-ui, sans-serif",
  palette: { bg: '#efe9df', text: '#1b1a17', highlight: '#ff4d1c', secondary: '#b3ab9d', accent: '#2b59ff' },
  Component: Drift,
}

export default drift
