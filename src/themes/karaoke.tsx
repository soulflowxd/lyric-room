import { AnimatePresence, motion, useReducedMotion } from '../lib/motion'
import { useEffect, useRef } from 'react'
import { useClock, useLyricCursor, useNow } from '../lib/clock'
import { useSeekLine } from '../lib/seekLine'
import type { Line, Palette, ThemeDef, ThemeProps } from '../lib/types'

const STROKE = '0.07em'

function Bokeh({ palette, still }: { palette: Palette; still: boolean }) {
  const blobs = [
    { x: 12, y: 18, s: 34, c: palette.accent },
    { x: 78, y: 12, s: 28, c: palette.highlight },
    { x: 60, y: 46, s: 40, c: palette.accent },
    { x: 24, y: 62, s: 26, c: palette.highlight },
    { x: 88, y: 70, s: 32, c: palette.accent },
    { x: 46, y: 8, s: 22, c: palette.highlight },
  ]
  return (
    <div aria-hidden style={{ position: 'absolute', inset: 0, background: palette.bg, overflow: 'hidden' }}>
      {blobs.map((b, i) => (
        <motion.div
          key={i}
          style={{
            position: 'absolute',
            left: `${b.x}cqw`,
            top: `${b.y}cqh`,
            width: `${b.s}cqmin`,
            height: `${b.s}cqmin`,
            marginLeft: `${-b.s / 2}cqmin`,
            marginTop: `${-b.s / 2}cqmin`,
            borderRadius: '50%',
            background: `radial-gradient(circle, color-mix(in srgb, ${b.c} 45%, transparent), transparent 68%)`,
            filter: 'blur(2cqmin)',
          }}
          animate={still ? undefined : { x: ['0cqw', `${i % 2 ? 4 : -4}cqw`, '0cqw'], y: ['0cqh', `${i % 3 ? -5 : 5}cqh`, '0cqh'] }}
          transition={still ? undefined : { duration: 14 + i * 3, repeat: Infinity, ease: 'easeInOut' }}
        />
      ))}
    </div>
  )
}

/** Current line: per-word left-to-right colour sweep plus a bouncing ball. */
function SungLine({ line, palette, size, live, wordIndex, arc }: { line: Line; palette: Palette; size: string; live: boolean; wordIndex: number; arc: boolean }) {
  const t = useNow(live)
  const getTime = useClock()
  const ballRef = useRef<HTMLDivElement>(null)
  const wordRefs = useRef<(HTMLSpanElement | null)[]>([])

  // The ball is positioned straight in the DOM each frame from measured word centres.
  useEffect(() => {
    const ball = ballRef.current
    if (!ball) return
    let raf = 0
    const place = () => {
      const now = getTime()
      const words = line.words
      const centre = (i: number) => {
        const el = wordRefs.current[i]
        return el ? { x: el.offsetLeft + el.offsetWidth / 2, y: el.offsetTop } : null
      }
      let i = -1
      for (let k = 0; k < words.length; k++) if (words[k].start <= now) i = k
      const a = centre(Math.max(0, i))
      const b = i >= 0 && i < words.length - 1 ? centre(i + 1) : null
      if (!a) {
        ball.style.opacity = '0'
      } else {
        let x = a.x
        let y = a.y
        let lift = 0
        if (i < 0) {
          // Waiting for the first word: hover left of it.
          x = a.x - 1.2 * ball.offsetWidth
        } else if (b) {
          const f = Math.max(0, Math.min(1, (now - words[i].start) / Math.max(1, words[i + 1].start - words[i].start)))
          x = a.x + (b.x - a.x) * f
          y = a.y + (b.y - a.y) * f
          lift = arc ? Math.sin(Math.PI * f) : 0
        }
        const h = ball.offsetWidth
        ball.style.opacity = '1'
        ball.style.transform = `translate(${x - h / 2}px, ${y - h * 1.3 - lift * h * 2.2}px)`
      }
      if (live) raf = requestAnimationFrame(place)
    }
    place()
    return () => cancelAnimationFrame(raf)
  }, [getTime, line, live, arc])

  return (
    <div style={{ position: 'relative', fontSize: size, lineHeight: 1.25, textAlign: 'center', textWrap: 'balance' }}>
      <div
        ref={ballRef}
        aria-hidden
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: '0.3em',
          height: '0.3em',
          borderRadius: '50%',
          background: `radial-gradient(circle at 35% 30%, #fff, ${palette.highlight} 60%)`,
          boxShadow: `0 0 0.4em ${palette.highlight}`,
          opacity: 0,
        }}
      />
      {line.words.map((w, i) => {
        const p = live ? Math.max(0, Math.min(1, (t - w.start) / Math.max(1, w.end - w.start))) : i <= wordIndex ? 1 : 0
        return (
          <span key={i}>
            <span
              ref={(el) => {
                wordRefs.current[i] = el
              }}
              style={{ position: 'relative', display: 'inline-block' }}
            >
              <span style={{ color: palette.text, WebkitTextStroke: `${STROKE} #000`, paintOrder: 'stroke fill' }}>{w.text}</span>
              <span
                aria-hidden
                style={{
                  position: 'absolute',
                  inset: 0,
                  color: palette.highlight,
                  WebkitTextStroke: `${STROKE} #000`,
                  paintOrder: 'stroke fill',
                  clipPath: `inset(-0.2em ${(100 - p * 100).toFixed(1)}% -0.2em -0.1em)`,
                }}
              >
                {w.text}
              </span>
            </span>{' '}
          </span>
        )
      })}
    </div>
  )
}

/** Countdown lights before the next line comes in (3 seconds). */
function Countdown({ until, palette, live }: { until: number; palette: Palette; live: boolean }) {
  const t = useNow(live)
  const left = (until - t) / 1000
  return (
    <div style={{ display: 'flex', gap: '0.4em', justifyContent: 'center', marginBottom: '0.4em' }} aria-hidden>
      {[3, 2, 1].map((n) => (
        <span
          key={n}
          style={{
            width: '0.35em',
            height: '0.35em',
            borderRadius: '50%',
            background: palette.highlight,
            opacity: left > 0 && left <= n ? 1 : 0.15,
            transition: 'opacity 120ms',
          }}
        />
      ))}
    </div>
  )
}

const SPRING = { type: 'spring', stiffness: 420, damping: 34 } as const

function Karaoke({ lyrics, track, palette, font, scale, preview }: ThemeProps) {
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const reduce = !!useReducedMotion()
  const still = reduce || !!preview
  const transparent = palette.bg === 'transparent'
  const seekLine = useSeekLine(lyrics, preview)

  const line = lyrics.lines[lineIndex]
  const nextIndex = lyrics.lines.findIndex((l, i) => i > lineIndex && !l.gap)
  const next = nextIndex >= 0 ? lyrics.lines[nextIndex] : undefined
  const size = `min(${(5.6 * scale).toFixed(2)}cqw, ${(10 * scale).toFixed(2)}cqh)`
  const shadow = transparent ? 'drop-shadow(0 2px 8px rgba(0,0,0,0.6))' : undefined
  const outlined = { WebkitTextStroke: `${STROKE} #000`, paintOrder: 'stroke fill' } as const

  let current: React.ReactNode
  if (!lyrics.synced) {
    current = <div style={{ fontSize: size, ...outlined }}>no synced lyrics</div>
  } else if (lineIndex < 0 || line.gap) {
    // Intro or instrumental: the title (intro) or a countdown into the next line.
    current = (
      <div style={{ fontSize: size, textAlign: 'center' }}>
        {next && <Countdown until={next.start} palette={palette} live={!preview} />}
        <div style={{ ...outlined, color: palette.text }}>{lineIndex < 0 ? track?.title : '♪'}</div>
        {lineIndex < 0 && <div style={{ fontSize: '0.4em', color: palette.secondary, marginTop: '0.4em' }}>{track?.artist}</div>}
      </div>
    )
  } else {
    current = <SungLine line={line} palette={palette} size={size} live={!preview} wordIndex={wordIndex} arc={!reduce} />
  }

  return (
    <div style={{ position: 'absolute', inset: 0, containerType: 'size', overflow: 'hidden' }}>
      {!transparent && <Bokeh palette={palette} still={still} />}
      <div
        style={{
          position: 'absolute',
          left: '6cqw',
          right: '6cqw',
          bottom: '10cqh',
          minHeight: '36cqh',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'flex-end',
          alignItems: 'center',
          gap: '3cqh',
          fontFamily: font,
          fontWeight: 800,
          filter: shadow,
        }}
      >
        {/* The upcoming line and the sung line share a layoutId, so when a line comes in, the small
            upcoming line rises and grows into the big spot instead of vanishing and fading in again. */}
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.div
            key={`c${lineIndex}`}
            layoutId={still ? undefined : `line-${lineIndex}`}
            {...seekLine(lineIndex)}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={still ? { duration: 0.12 } : SPRING}
          >
            {current}
          </motion.div>
          {lyrics.synced && next && (
            <motion.div
              key={`n${nextIndex}`}
              layoutId={still ? undefined : `line-${nextIndex}`}
              {...seekLine(nextIndex)}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={still ? { duration: 0.12 } : SPRING}
              style={{
                fontSize: `calc(${size} * 0.66)`,
                color: palette.secondary,
                textAlign: 'center',
                textWrap: 'balance',
                minHeight: '1.3em',
                ...outlined,
                WebkitTextStroke: `0.05em rgba(0,0,0,0.8)`,
              }}
            >
              {next.text}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  )
}

const karaoke: ThemeDef = {
  id: 'karaoke',
  name: 'Karaoke',
  blurb: 'Words fill left to right with a bouncing ball, karaoke-bar style',
  palette: { bg: '#0b0820', text: '#ffffff', highlight: '#29d3ff', secondary: '#a69fd6', accent: '#ff4fa3' },
  font: "'Allo Sharp', system-ui, sans-serif",
  Component: Karaoke,
}

export default karaoke
