import { AnimatePresence, motion, useReducedMotion } from '../lib/motion'
import { useMemo } from 'react'
import { useLyricCursor } from '../lib/clock'
import type { Line, ThemeDef, ThemeProps } from '../lib/types'

const S = 1000 // square viewbox
const C = S / 2

function rng(seed: number) {
  let s = seed >>> 0 || 1
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

type Spoke = { a: number; len: number; x: number; y: number; lx: number; ly: number; anchor: 'start' | 'middle' | 'end' }

function buildWeb(line: Line, seed: number) {
  const r = rng(seed * 104729 + 3)
  const n = Math.max(3, line.words.length)
  const rot = r() * Math.PI * 2
  const spokes: Spoke[] = []
  for (let i = 0; i < n; i++) {
    const a = rot + (i / n) * Math.PI * 2 + (r() - 0.5) * 0.25
    const len = 300 + r() * 70
    const x = C + Math.cos(a) * len
    const y = C + Math.sin(a) * len
    const lx = C + Math.cos(a) * (len + 34)
    const ly = C + Math.sin(a) * (len + 34) + 10
    const cos = Math.cos(a)
    spokes.push({ a, len, x, y, lx, ly, anchor: cos > 0.35 ? 'start' : cos < -0.35 ? 'end' : 'middle' })
  }
  // Spiral rings: fractions of each spoke's length.
  const rings = [0.22, 0.38, 0.54, 0.7, 0.86]
  return { spokes, rings }
}

function point(s: Spoke, f: number) {
  return [C + Math.cos(s.a) * s.len * f, C + Math.sin(s.a) * s.len * f] as const
}

function WebView({
  line,
  seed,
  active,
  wordIndex,
  props,
  reduce,
}: {
  line: Line
  seed: number
  active: boolean
  wordIndex: number
  props: ThemeProps
  reduce: boolean | null
}) {
  const { palette, font, scale, preview } = props
  const { spokes, rings } = useMemo(() => buildWeb(line, seed), [line, seed])
  const transparent = palette.bg === 'transparent'
  const words = line.words.length ? line.words.map((w) => w.text) : [line.text]
  const fontSize = (preview ? 40 : 32) * scale
  const reached = active ? wordIndex : spokes.length - 1
  const sungCount = Math.min(spokes.length, reached + 1)

  return (
    <motion.svg
      viewBox={`-140 -60 ${S + 280} ${S + 120}`}
      preserveAspectRatio="xMidYMid meet"
      initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.85 }}
      transition={{ duration: reduce ? 0.2 : 0.8, ease: [0.22, 1, 0.36, 1] }}
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible' }}
    >
      <defs>
        <filter id={`dew-${seed}`} x="-100%" y="-100%" width="300%" height="300%">
          <feGaussianBlur stdDeviation="3" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {/* Spokes draw out from the hub as their word is sung. */}
      {spokes.map((s, i) => (
        <line
          key={`s${i}`}
          x1={C}
          y1={C}
          x2={s.x}
          y2={s.y}
          stroke={palette.secondary}
          strokeWidth={1.6}
          pathLength={1}
          strokeDasharray="1 1"
          strokeDashoffset={i < sungCount ? 0 : 1}
          style={{ transition: reduce ? undefined : 'stroke-dashoffset 420ms cubic-bezier(.22,1,.36,1)' }}
        />
      ))}

      {/* Spiral segments link each sung spoke to the previous one. */}
      {rings.map((f, ri) =>
        spokes.map((s, i) => {
          if (i === 0) return null
          const on = i < sungCount
          const [x0, y0] = point(spokes[i - 1], f)
          const [x1, y1] = point(s, f)
          // Sag slightly toward the hub, like silk under its own weight.
          const mx = (x0 + x1) / 2
          const my = (y0 + y1) / 2
          const qx = mx + (C - mx) * 0.08
          const qy = my + (C - my) * 0.08
          return (
            <path
              key={`r${ri}-${i}`}
              d={`M ${x0} ${y0} Q ${qx} ${qy} ${x1} ${y1}`}
              fill="none"
              stroke={palette.secondary}
              strokeWidth={1}
              opacity={0.75}
              pathLength={1}
              strokeDasharray="1 1"
              strokeDashoffset={on ? 0 : 1}
              style={{ transition: reduce ? undefined : `stroke-dashoffset 380ms ${120 + ri * 40}ms ease-out` }}
            />
          )
        }),
      )}
      {/* Close the web once the last word is reached. */}
      {sungCount === spokes.length &&
        rings.map((f, ri) => {
          const [x0, y0] = point(spokes[spokes.length - 1], f)
          const [x1, y1] = point(spokes[0], f)
          return (
            <motion.line
              key={`c${ri}`}
              x1={x0}
              y1={y0}
              x2={x1}
              y2={y1}
              stroke={palette.secondary}
              strokeWidth={1}
              initial={{ opacity: 0 }}
              animate={{ opacity: 0.75 }}
              transition={{ delay: ri * 0.05 }}
            />
          )
        })}

      {/* Dew drops on a few intersections of sung spokes. */}
      {spokes.slice(0, sungCount).map((s, i) =>
        rings.map((f, ri) => {
          if ((i * 7 + ri * 3 + seed) % 4 !== 0) return null
          const [x, y] = point(s, f)
          return (
            <motion.circle
              key={`d${i}-${ri}`}
              cx={x}
              cy={y}
              r={4}
              fill={palette.highlight}
              filter={`url(#dew-${seed})`}
              initial={{ opacity: 0 }}
              animate={{ opacity: 0.85 }}
              transition={{ duration: 0.4, delay: 0.3 + ri * 0.05 }}
            />
          )
        }),
      )}

      <circle cx={C} cy={C} r={6} fill={palette.text} opacity={0.6} />

      {/* Words at the spoke tips. */}
      {spokes.map((s, i) => {
        if (i >= words.length) return null
        const sung = i < sungCount
        const current = active && i === wordIndex
        return (
          <motion.text
            key={`w${i}`}
            x={s.lx}
            y={s.ly}
            textAnchor={s.anchor}
            initial={false}
            animate={{ opacity: sung ? 1 : 0.16 }}
            transition={{ duration: current ? 0.08 : 0.3 }}
            filter={current ? `url(#dew-${seed})` : undefined}
            style={{
              fontFamily: font,
              fontSize: current ? fontSize * 1.25 : fontSize,
              fontWeight: current ? 700 : 400,
              fill: current ? palette.highlight : palette.text,
              paintOrder: 'stroke',
              stroke: transparent ? 'rgba(0,0,0,0.55)' : 'transparent',
              strokeWidth: transparent ? 4 : 0,
              transition: 'font-size 160ms ease-out',
            }}
          >
            {words[i]}
          </motion.text>
        )
      })}
    </motion.svg>
  )
}

function Web(props: ThemeProps) {
  const { lyrics, track, palette, font, scale, preview, overlay } = props
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const reduce = useReducedMotion()
  const transparent = palette.bg === 'transparent'
  const shadow = transparent || overlay ? '0 2px 12px rgba(0,0,0,0.6)' : undefined

  const shownIndex = lyrics.synced ? lineIndex : 0
  const shown = lyrics.lines[shownIndex]
  const showWeb = !!shown && !shown.gap && (lyrics.synced ? lineIndex >= 0 : true)

  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', containerType: 'size' }}>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: transparent
            ? 'transparent'
            : `radial-gradient(60% 60% at 70% 20%, color-mix(in srgb, ${palette.highlight} 10%, ${palette.bg}), ${palette.bg} 70%)`,
        }}
      />
      {!transparent && !preview && (
        // Moon.
        <div
          aria-hidden
          style={{
            position: 'absolute',
            right: '8%',
            top: '12%',
            width: '9cqmin',
            height: '9cqmin',
            borderRadius: '50%',
            background: `radial-gradient(circle at 35% 35%, ${palette.text}, color-mix(in srgb, ${palette.text} 40%, transparent) 70%)`,
            boxShadow: `0 0 8cqmin color-mix(in srgb, ${palette.highlight} 30%, transparent)`,
            opacity: 0.5,
          }}
        />
      )}
      <div style={{ position: 'absolute', inset: preview ? '6%' : 'calc(var(--top-bar, 56px) + 2%) 6% 6%' }}>
        <AnimatePresence>
          {showWeb && (
            <WebView
              key={shownIndex}
              line={shown}
              seed={shownIndex + 1}
              active={lyrics.synced}
              wordIndex={wordIndex}
              props={props}
              reduce={reduce}
            />
          )}
        </AnimatePresence>
      </div>
      {!showWeb && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'grid',
            placeItems: 'center',
            textAlign: 'center',
            fontFamily: font,
            color: palette.secondary,
            textShadow: shadow,
            fontSize: `calc(${preview ? 6 : 3}cqmin * ${scale})`,
          }}
        >
          {lyrics.synced && lineIndex < 0 ? (
            <div>
              <div style={{ color: palette.text, fontWeight: 700 }}>{track?.title}</div>
              <div style={{ fontSize: '0.7em' }}>{track?.artist}</div>
            </div>
          ) : (
            <motion.span
              animate={reduce ? undefined : { opacity: [0.3, 1, 0.3] }}
              transition={{ duration: 2.4, repeat: Infinity }}
              style={{ letterSpacing: '0.4em' }}
            >
              · · ·
            </motion.span>
          )}
        </div>
      )}
    </div>
  )
}

const web: ThemeDef = {
  id: 'web',
  name: 'Web',
  blurb: 'A moonlit spider web that spins one spoke per sung word.',
  font: "'Space Grotesk Variable', system-ui, sans-serif",
  palette: {
    bg: '#070a14',
    text: '#dfe6f2',
    highlight: '#9ff3ff',
    secondary: 'rgba(214,224,240,0.5)',
    accent: '#5d7bb8',
  },
  Component: Web,
}

export default web
