import { AnimatePresence, motion, useReducedMotion } from '../lib/motion'
import { useMemo } from 'react'
import { useLyricCursor, useNow } from '../lib/clock'
import type { Line, ThemeDef, ThemeProps } from '../lib/types'

// Viewbox units: the branch lives in a 1000 x 600 space.
const W = 1000
const H = 600

function rng(seed: number) {
  let s = seed >>> 0 || 1
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

type Node = { x: number; y: number; twig: string | null; up: boolean }
type Branch = { d: string; length: number; nodes: Node[] }

/** A seeded, gently wavy branch from left to right with one node per word. */
function buildBranch(line: Line, seed: number): Branch {
  const r = rng(seed * 7919 + 17)
  const n = Math.max(1, line.words.length)
  const pts: [number, number][] = []
  const segs = 6
  for (let i = 0; i <= segs; i++) {
    const x = 60 + (i / segs) * (W - 120)
    const y = H * 0.55 + Math.sin(i * 1.3 + r() * 2) * 40 + (r() - 0.5) * 50
    pts.push([x, y])
  }
  // Smooth cubic path through the points.
  let d = `M ${pts[0][0]} ${pts[0][1]}`
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1]
    const [x1, y1] = pts[i]
    const cx = (x0 + x1) / 2
    d += ` C ${cx} ${y0}, ${cx} ${y1}, ${x1} ${y1}`
  }
  const yAt = (x: number) => {
    const t = Math.min(segs - 1e-6, Math.max(0, ((x - 60) / (W - 120)) * segs))
    const i = Math.floor(t)
    const f = t - i
    const e = f * f * (3 - 2 * f) // matches the smooth cubic closely enough
    return pts[i][1] + (pts[i + 1][1] - pts[i][1]) * e
  }
  const nodes: Node[] = []
  for (let i = 0; i < n; i++) {
    const x = 60 + ((i + 0.5) / n) * (W - 120)
    const y = yAt(x)
    const up = i % 2 === 0
    const hasTwig = r() > 0.35
    const len = 30 + r() * 40
    const dir = up ? -1 : 1
    const tx = x + (r() - 0.3) * 50
    const ty = y + dir * len
    const twig = hasTwig ? `M ${x} ${y} Q ${x + (tx - x) * 0.3} ${y + dir * len * 0.7}, ${tx} ${ty}` : null
    nodes.push({ x, y, twig, up })
  }
  return { d, length: W * 1.2, nodes }
}

function BranchView({
  line,
  seed,
  active,
  wordIndex,
  progress,
  props,
  reduce,
}: {
  line: Line
  seed: number
  active: boolean
  wordIndex: number
  progress: number
  props: ThemeProps
  reduce: boolean | null
}) {
  const { palette, font, scale, preview } = props
  const b = useMemo(() => buildBranch(line, seed), [line, seed])
  const fontSize = (preview ? 34 : 30) * scale
  const transparent = palette.bg === 'transparent'
  const grown = active ? progress : 1
  return (
    <motion.svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="xMidYMid meet"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reduce ? { opacity: 0 } : { opacity: 0, y: -80 }}
      transition={{ duration: reduce ? 0.2 : 0.9, ease: [0.22, 1, 0.36, 1] }}
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible' }}
    >
      <defs>
        <filter id={`glow-${seed}`} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="6" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      <path
        d={b.d}
        fill="none"
        stroke={palette.secondary}
        strokeWidth={5}
        strokeLinecap="round"
        pathLength={1}
        strokeDasharray="1 1"
        strokeDashoffset={1 - grown}
        style={{ transition: reduce ? undefined : 'stroke-dashoffset 120ms linear' }}
      />
      {b.nodes.map((nd, i) => {
        const sung = !active || i <= wordIndex
        const current = active && i === wordIndex
        const word = line.words[i]?.text ?? line.text
        const labelY = nd.up ? nd.y - 34 : nd.y + 50
        return (
          <g key={i}>
            {nd.twig && (
              <path
                d={nd.twig}
                fill="none"
                stroke={palette.secondary}
                strokeWidth={2.5}
                strokeLinecap="round"
                pathLength={1}
                strokeDasharray="1 1"
                strokeDashoffset={sung ? 0 : 1}
                opacity={0.7}
                style={{ transition: 'stroke-dashoffset 500ms ease-out' }}
              />
            )}
            <motion.circle
              cx={nd.x}
              cy={nd.y}
              initial={false}
              animate={{ r: current ? 11 : sung ? 7 : 0, opacity: sung ? 1 : 0 }}
              transition={reduce ? { duration: 0.15 } : { type: 'spring', stiffness: 420, damping: 20 }}
              fill={current ? palette.highlight : palette.accent}
              filter={current ? `url(#glow-${seed})` : undefined}
            />
            <motion.text
              x={nd.x}
              y={labelY}
              textAnchor="middle"
              initial={false}
              animate={{ opacity: sung ? 1 : 0.18, scale: current && !reduce ? 1.18 : 1 }}
              transition={reduce ? { duration: 0.15 } : { type: 'spring', stiffness: 380, damping: 24 }}
              style={{
                fontFamily: font,
                fontSize: current ? fontSize * 1.15 : fontSize,
                fontWeight: current ? 700 : 500,
                fill: current ? palette.highlight : palette.text,
                transformBox: 'fill-box',
                transformOrigin: 'center',
                paintOrder: 'stroke',
                stroke: transparent ? 'rgba(0,0,0,0.55)' : 'transparent',
                strokeWidth: transparent ? 4 : 0,
              }}
              filter={current ? `url(#glow-${seed})` : undefined}
            >
              {word}
            </motion.text>
          </g>
        )
      })}
    </motion.svg>
  )
}

function Branches(props: ThemeProps) {
  const { lyrics, track, palette, font, scale, preview, overlay } = props
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const reduce = useReducedMotion()
  const t = useNow(lyrics.synced && !preview)
  const transparent = palette.bg === 'transparent'
  const shadow = transparent || overlay ? '0 2px 12px rgba(0,0,0,0.6)' : undefined

  const line = lyrics.lines[lineIndex]
  const showLine = lyrics.synced ? line && !line.gap : lyrics.lines.length > 0
  // In unsynced mode show the first line fully grown.
  const shownIndex = lyrics.synced ? lineIndex : 0
  const shown = lyrics.lines[shownIndex]
  // Grow the stem word by word so it always reaches the bud being sung (node i sits at (i+0.5)/n),
  // creeping part of the way toward the next bud while the word lasts.
  let progress = 1
  if (lyrics.synced && line && line.words.length) {
    const n = line.words.length
    if (wordIndex < 0) progress = 0.04
    else if (wordIndex >= n - 1) progress = 1
    else {
      const w = line.words[wordIndex]
      const within = preview ? 0.5 : Math.min(1, Math.max(0, (t - w.start) / Math.max(1, w.end - w.start)))
      progress = (wordIndex + 0.5 + within * 0.6) / n
    }
  }

  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', containerType: 'size' }}>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: transparent
            ? 'transparent'
            : `radial-gradient(90% 70% at 50% 60%, color-mix(in srgb, ${palette.accent} 18%, ${palette.bg}), ${palette.bg})`,
        }}
      />
      <div style={{ position: 'absolute', inset: preview ? '4%' : '10% 6%' }}>
        <AnimatePresence>
          {showLine && shown && (
            <BranchView
              key={shownIndex}
              line={shown}
              seed={shownIndex + 1}
              active={lyrics.synced}
              wordIndex={wordIndex}
              progress={progress}
              props={props}
              reduce={reduce}
            />
          )}
        </AnimatePresence>
      </div>
      {(!showLine || lineIndex < 0) && (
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
          {lineIndex < 0 && lyrics.synced ? (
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
              ❧
            </motion.span>
          )}
        </div>
      )}
    </div>
  )
}

const branches: ThemeDef = {
  id: 'branches',
  name: 'Branches',
  blurb: 'Each line grows as a branch; words bud along it as they are sung.',
  font: "'Fraunces', Georgia, serif",
  palette: {
    bg: '#0b140e',
    text: '#efe8d4',
    highlight: '#c6f25a',
    secondary: 'rgba(239,232,212,0.45)',
    accent: '#7fae5a',
  },
  Component: Branches,
}

export default branches
