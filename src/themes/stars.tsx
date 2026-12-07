import { AnimatePresence, motion, useReducedMotion } from '../lib/motion'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useLyricCursor } from '../lib/clock'
import type { Line, Palette, ThemeDef, ThemeProps } from '../lib/types'

/** Deterministic PRNG so each line always gets the same web. */
function rng(seed: number) {
  let s = (Math.abs(seed) * 2654435761) % 2147483647 || 1
  return () => {
    s = (s * 16807) % 2147483647
    return (s - 1) / 2147483646
  }
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))

type Node = { x: number; y: number; word: number | null; tw: number }
type Edge = { a: number; b: number }

/**
 * A star-map web for one line: one node per word (placed left → right in sung order)
 * plus unlabeled filler stars, each linked to its 2–3 nearest neighbours.
 * Coordinates are in pixels of the measured box.
 */
function buildWeb(wordCount: number, seed: number, w: number, h: number, fillers: number) {
  const r = rng(seed * 31 + 11)
  const x0 = w * 0.1
  const spanX = w * 0.8
  const y0 = h * 0.25
  const spanY = h * 0.5
  const nodes: Node[] = []

  for (let i = 0; i < wordCount; i++) {
    const t = wordCount === 1 ? 0.5 : i / (wordCount - 1)
    const x = x0 + spanX * t + (r() - 0.5) * (spanX / Math.max(wordCount, 2)) * 0.5
    // Zig-zag so neighbouring labels sit apart, with a seeded wave through the line.
    const wave = Math.sin(t * Math.PI * (1 + r())) * 0.25
    const zig = wordCount > 3 ? (i % 2 ? 0.16 : -0.16) : 0
    const y = y0 + spanY * clamp(0.5 + wave + zig + (r() - 0.5) * 0.12, 0.04, 0.96)
    nodes.push({ x: clamp(x, w * 0.06, w * 0.94), y, word: i, tw: r() })
  }
  for (let i = 0; i < fillers; i++) {
    nodes.push({
      x: x0 - w * 0.04 + r() * (spanX + w * 0.08),
      y: y0 - h * 0.06 + r() * (spanY + h * 0.12),
      word: null,
      tw: r(),
    })
  }

  const seen = new Set<string>()
  const edges: Edge[] = []
  const link = (a: number, b: number) => {
    const k = a < b ? `${a}-${b}` : `${b}-${a}`
    if (a === b || seen.has(k)) return
    seen.add(k)
    edges.push({ a, b })
  }
  nodes.forEach((n, i) => {
    const near = nodes
      .map((m, j) => ({ j, d: (m.x - n.x) ** 2 + (m.y - n.y) ** 2 }))
      .filter((o) => o.j !== i)
      .sort((p, q) => p.d - q.d)
    const k = 2 + (n.tw > 0.6 ? 1 : 0)
    near.slice(0, k).forEach((o) => link(i, o.j))
  })
  // Reading path: consecutive words are always connected.
  for (let i = 0; i + 1 < wordCount; i++) link(i, i + 1)
  return { nodes, edges }
}

/** Four-pointed sparkle with concave sides. */
const sparkle = (cx: number, cy: number, r: number) =>
  `M${cx},${cy - r} Q${cx},${cy} ${cx + r},${cy} Q${cx},${cy} ${cx},${cy + r} Q${cx},${cy} ${cx - r},${cy} Q${cx},${cy} ${cx},${cy - r}Z`

const glow = (c: string, strength = 1) =>
  [
    `0 0 ${6 * strength}px color-mix(in srgb, ${c} 90%, transparent)`,
    `0 0 ${18 * strength}px color-mix(in srgb, ${c} 60%, transparent)`,
    `0 0 ${42 * strength}px color-mix(in srgb, ${c} 40%, transparent)`,
  ].join(', ')

function useSize() {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, size] as const
}

type WebProps = {
  line: Line
  lineIndex: number
  wordIndex: number
  w: number
  h: number
  fontPx: number
  palette: Palette
  preview?: boolean
  reduce: boolean
  overlay?: boolean
}

function Web({ line, lineIndex, wordIndex, w, h, fontPx, palette, preview, reduce, overlay }: WebProps) {
  const fillers = preview ? 10 : 30
  const { nodes, edges } = useMemo(
    () => buildWeb(line.words.length, lineIndex, w, h, fillers),
    [line.words.length, lineIndex, w, h, fillers],
  )
  const hl = palette.highlight
  const gid = `spark-glow-${lineIndex}`
  const twinkle = !preview && !reduce
  const shadowBase = overlay ? '0 2px 10px rgba(0,0,0,0.85), ' : ''

  const isSung = (n: Node) => n.word !== null && n.word <= wordIndex
  const isActive = (n: Node) => n.word !== null && n.word === wordIndex

  return (
    <>
      <svg width={w} height={h} style={{ position: 'absolute', inset: 0, overflow: 'visible' }} aria-hidden>
        <defs>
          <radialGradient id={gid}>
            <stop offset="0%" stopColor={hl} stopOpacity={0.55} />
            <stop offset="100%" stopColor={hl} stopOpacity={0} />
          </radialGradient>
        </defs>

        {edges.map((e, i) => {
          const A = nodes[e.a]
          const B = nodes[e.b]
          const toActive = isActive(A) || isActive(B)
          const bothSung = isSung(A) && isSung(B)
          const stroke = toActive ? hl : bothSung ? `color-mix(in srgb, ${hl} 55%, ${palette.secondary})` : palette.secondary
          const opacity = toActive ? 0.8 : bothSung ? 0.45 : 0.22
          const common = {
            x1: A.x,
            y1: A.y,
            x2: B.x,
            y2: B.y,
            stroke,
            strokeWidth: toActive ? 1.1 : 0.6,
            strokeLinecap: 'round' as const,
          }
          return toActive && !reduce && !preview ? (
            <motion.line
              key={`${i}-a${wordIndex}`}
              {...common}
              initial={{ pathLength: 0, opacity: 0.2 }}
              animate={{ pathLength: 1, opacity }}
              transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
            />
          ) : (
            <line key={i} {...common} opacity={opacity} style={{ transition: 'opacity 400ms, stroke 400ms' }} />
          )
        })}

        {nodes.map((n, i) => {
          if (n.word === null) {
            // Filler: tiny dot or small faint sparkle.
            const r = n.tw > 0.75 ? fontPx * 0.22 : 0
            return r ? (
              <path
                key={i}
                d={sparkle(n.x, n.y, r)}
                fill={palette.text}
                opacity={0.35}
                style={twinkle ? { animation: `lr-twinkle ${2.5 + n.tw * 3}s ease-in-out ${n.tw * 2}s infinite` } : undefined}
              />
            ) : (
              <circle
                key={i}
                cx={n.x}
                cy={n.y}
                r={Math.max(0.8, fontPx * 0.06)}
                fill={palette.text}
                opacity={0.4}
                style={twinkle ? { animation: `lr-twinkle ${2 + n.tw * 4}s ease-in-out ${n.tw * 3}s infinite` } : undefined}
              />
            )
          }
          const active = isActive(n)
          const sung = isSung(n)
          if (!sung) return <circle key={i} cx={n.x} cy={n.y} r={Math.max(1, fontPx * 0.1)} fill={palette.text} opacity={0.55} />
          const r = fontPx * (active ? 0.75 : 0.42)
          return (
            <g key={i}>
              <circle cx={n.x} cy={n.y} r={r * 3} fill={`url(#${gid})`} opacity={active ? 1 : 0.5} />
              <motion.path
                d={sparkle(n.x, n.y, r)}
                fill={active ? hl : `color-mix(in srgb, ${hl} 70%, ${palette.text})`}
                initial={reduce || preview ? false : { scale: 0.4, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ type: 'spring', stiffness: 380, damping: 18 }}
                style={{ transformOrigin: `${n.x}px ${n.y}px` }}
              />
            </g>
          )
        })}
      </svg>

      {/* Labels as HTML so the glow can use layered text-shadows. */}
      {nodes.map((n, i) => {
        if (n.word === null) return null
        const word = line.words[n.word]
        const active = isActive(n)
        const sung = isSung(n)
        const below = n.word % 2 === 1
        if (active) {
          return (
            <motion.div
              key={`${i}-active`}
              initial={reduce || preview ? { opacity: 0 } : { opacity: 0.4, scale: 0.85 }}
              animate={{ opacity: 1, scale: 1 }}
              // Fast fade so quick words are fully lit almost immediately; the spring only drives the pop.
              transition={
                reduce
                  ? { duration: 0.15 }
                  : { opacity: { duration: 0.08 }, scale: { type: 'spring', stiffness: 420, damping: 22 } }
              }
              style={{
                position: 'absolute',
                left: n.x,
                top: n.y,
                x: '-50%',
                y: below ? '35%' : '-135%',
                fontSize: fontPx * 2.4,
                fontWeight: 800,
                color: hl,
                whiteSpace: 'nowrap',
                textShadow: shadowBase + glow(hl, preview ? 0.4 : 1),
                zIndex: 2,
                pointerEvents: 'none',
              }}
            >
              {word.text}
            </motion.div>
          )
        }
        return (
          <div
            key={i}
            style={{
              position: 'absolute',
              left: n.x,
              top: n.y,
              transform: `translate(-50%, ${below ? '45%' : '-145%'})`,
              fontSize: fontPx,
              fontStyle: 'italic',
              fontWeight: sung ? 600 : 400,
              color: sung ? `color-mix(in srgb, ${hl} 70%, ${palette.text})` : palette.text,
              opacity: sung ? 1 : 0.7,
              whiteSpace: 'nowrap',
              textShadow: shadowBase + (sung ? glow(hl, 0.35) : ''),
              transition: 'color 300ms, opacity 300ms',
              pointerEvents: 'none',
            }}
          >
            {word.text}
          </div>
        )
      })}
    </>
  )
}

function Stars({ lyrics, track, palette, font, scale, preview, overlay }: ThemeProps) {
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const reduce = !!useReducedMotion()
  const [ref, { w, h }] = useSize()
  const line = lyrics.lines[lineIndex]
  const fontPx = Math.max(6, Math.min(w * 0.022, h * 0.04) * scale)
  const hl = palette.highlight
  const shadowBase = overlay ? '0 2px 10px rgba(0,0,0,0.85), ' : ''

  // Very faint distant star field (full window only).
  const field = useMemo(() => {
    const r = rng(42)
    return Array.from({ length: 60 }, () => ({ x: r() * 100, y: r() * 100, s: 0.5 + r() * 1.1, o: 0.08 + r() * 0.2 }))
  }, [])

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        background: palette.bg,
        color: palette.text,
        fontFamily: font,
      }}
    >
      <style>{`@keyframes lr-twinkle{0%,100%{opacity:.15}50%{opacity:.55}}@keyframes lr-pulse{0%,100%{transform:scale(.8);opacity:.5}50%{transform:scale(1.15);opacity:1}}`}</style>
      <div ref={ref} style={{ position: 'absolute', inset: 0, containerType: 'size' }}>
        {!preview && !overlay && palette.bg !== 'transparent' && (
          <svg width="100%" height="100%" style={{ position: 'absolute', inset: 0 }} aria-hidden>
            {field.map((s, i) => (
              <circle key={i} cx={`${s.x}%`} cy={`${s.y}%`} r={s.s} fill={palette.text} opacity={s.o} />
            ))}
          </svg>
        )}

        {!lyrics.synced ? (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              overflowY: 'auto',
              padding: '8cqh 8cqw',
              textAlign: 'center',
              fontStyle: 'italic',
              fontSize: `${2.6 * scale}cqmin`,
              lineHeight: 1.6,
              color: palette.text,
              textShadow: shadowBase + glow(hl, 0.2),
            }}
          >
            {lyrics.lines.map((l, i) => (
              <div key={i}>{l.text || '✦'}</div>
            ))}
          </div>
        ) : w > 0 ? (
          <AnimatePresence>
            {lineIndex < 0 ? (
              <motion.div
                key="intro"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.6 }}
                style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', textAlign: 'center' }}
              >
                <div>
                  <div style={{ fontSize: fontPx * 2.6, fontStyle: 'italic', color: hl, textShadow: shadowBase + glow(hl, preview ? 0.4 : 1) }}>
                    {track?.title ?? ''}
                  </div>
                  <div style={{ fontSize: fontPx * 1.1, color: palette.secondary, paddingTop: fontPx * 0.6 }}>{track?.artist ?? ''}</div>
                </div>
              </motion.div>
            ) : line?.gap ? (
              <motion.div
                key={`gap-${lineIndex}`}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.6 }}
                style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}
              >
                <svg
                  width={fontPx * 6}
                  height={fontPx * 6}
                  viewBox="-30 -30 60 60"
                  style={{ animation: preview || reduce ? undefined : 'lr-pulse 3.2s ease-in-out infinite', overflow: 'visible' }}
                  aria-hidden
                >
                  <defs>
                    <radialGradient id="gap-glow">
                      <stop offset="0%" stopColor={hl} stopOpacity={0.5} />
                      <stop offset="100%" stopColor={hl} stopOpacity={0} />
                    </radialGradient>
                  </defs>
                  <circle r={28} fill="url(#gap-glow)" />
                  <path d={sparkle(0, 0, 12)} fill={hl} />
                </svg>
              </motion.div>
            ) : line ? (
              <motion.div
                key={`line-${lineIndex}`}
                initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.97 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={reduce ? { opacity: 0 } : { opacity: 0, y: -h * 0.04, scale: 1.02 }}
                transition={{ duration: reduce ? 0.3 : 0.7, ease: [0.22, 1, 0.36, 1] }}
                style={{ position: 'absolute', inset: 0 }}
              >
                <Web
                  line={line}
                  lineIndex={lineIndex}
                  wordIndex={wordIndex}
                  w={w}
                  h={h}
                  fontPx={fontPx}
                  palette={palette}
                  preview={preview}
                  reduce={reduce}
                  overlay={overlay}
                />
              </motion.div>
            ) : null}
          </AnimatePresence>
        ) : null}
      </div>
    </div>
  )
}

const stars: ThemeDef = {
  id: 'stars',
  name: 'Constellation',
  blurb: 'Each line becomes a glowing star map; the word being sung blazes gold.',
  font: 'Fraunces',
  palette: {
    bg: '#000000',
    text: 'rgba(255,240,225,0.85)',
    highlight: '#f2c38b',
    secondary: 'rgba(255,240,225,0.35)',
    accent: '#c77dff',
  },
  Component: Stars,
}

export default stars
