import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from '../lib/motion'
import { useEffect, useRef, type ReactNode } from 'react'
import { useAudioRef } from '../lib/audio'
import { useLyricCursor } from '../lib/clock'
import { Fit, fitSize } from '../lib/fitText'
import type { Lyrics, Palette, ThemeDef, ThemeProps } from '../lib/types'

/**
 * Spotlight: one huge word at a time over soft drifting colour blobs. The look changes on
 * every new lyric line (deterministic per line index): Ladder, Giant extruded, Label,
 * Pair + stroke and Blur-in.
 */

type Look = 'ladder' | 'giant' | 'label' | 'pair' | 'blur'
const LOOKS: Look[] = ['ladder', 'giant', 'label', 'pair', 'blur']

const SPRING = { type: 'spring', stiffness: 520, damping: 34, mass: 0.7 } as const
const FADE = { duration: 0.15 } as const
const OVERLAY_SHADOW = '0 4px 32px rgba(0,0,0,0.7), 0 1px 4px rgba(0,0,0,0.6)'

/** Strip surrounding punctuation but keep the original case. */
const clean = (w: string) => w.replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}'!?]+$/gu, '') || w

/** Deterministic look per line: (i * 2) mod 5 never repeats on consecutive lines. */
function lookFor(lineIndex: number, lyrics: Lyrics): Look {
  const seed = lyrics.lines.length % LOOKS.length
  return LOOKS[(Math.max(0, lineIndex) * 2 + seed) % LOOKS.length]
}

/**
 * Desired font size for a word: about `w`% of the width and at most `h`% of the height, times `scale`.
 * This is only the starting size: <Fit> measures the real rendered result and shrinks it
 * (via --fit) so nothing ever leaves the window, whatever the glyphs, scale or window size.
 */
function fit(word: string, scale: number, w = 88, h = 40, widthScale = scale) {
  const n = Math.max(2, word.length)
  const byWidth = (w / (n * 0.74)) * widthScale
  return fitSize(`min(${byWidth.toFixed(2)}cqw, ${(h * scale).toFixed(2)}cqh)`)
}

const mix = (c: string, pct: number, other: string) => `color-mix(in srgb, ${c} ${pct}%, ${other})`

/** Thick block-letter extrusion: stacked 1-step text-shadows in a darker tan, plus a floor shadow. */
function extrusion(accent: string, overlay: boolean) {
  const layers: string[] = []
  for (let i = 1; i <= 14; i++) {
    const shade = mix(accent, Math.round(62 - i * 2.4), '#2a160c')
    layers.push(`0 ${(i * 0.0075).toFixed(4)}em 0 ${shade}`)
  }
  layers.push('0 0.14em 0.08em rgba(0,0,0,0.45)')
  if (overlay) layers.push(OVERLAY_SHADOW)
  return layers.join(', ')
}

// ---------- pieces ----------

/** Audio pulse: scale comes from a CSS variable written by the root's rAF loop (no React state). */
function Pulse({ children }: { children: ReactNode }) {
  return (
    <div style={{ display: 'inline-block', transform: 'scale(var(--sp-pulse, 1))', transformOrigin: 'center', willChange: 'transform' }}>
      {children}
    </div>
  )
}

const KEYFRAMES = `
@keyframes sp-drift-a { from { transform: translate(-50%,-50%) translate(0,0) scale(1) } to { transform: translate(-50%,-50%) translate(10cqw,8cqh) scale(1.18) } }
@keyframes sp-drift-b { from { transform: translate(-50%,-50%) translate(0,0) scale(1.1) } to { transform: translate(-50%,-50%) translate(-12cqw,-6cqh) scale(0.92) } }
@keyframes sp-drift-c { from { transform: translate(-50%,-50%) translate(0,0) scale(0.95) } to { transform: translate(-50%,-50%) translate(6cqw,-10cqh) scale(1.12) } }
`

const GRAIN =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/></filter><rect width='100%' height='100%' filter='url(%23n)' opacity='0.6'/></svg>\")"

/** Big soft album-tinted blobs, slow drift, grain and vignette. Static and grain-free in previews. */
function Backdrop({ palette, animate, preview }: { palette: Palette; animate: boolean; preview: boolean }) {
  const blobs: [string, string, string, string, string, number][] = [
    [palette.highlight, '90cqmax', '22%', '30%', 'sp-drift-a', 26],
    [palette.accent, '80cqmax', '82%', '70%', 'sp-drift-b', 31],
    [palette.text, '60cqmax', '60%', '18%', 'sp-drift-c', 37],
  ]
  return (
    <div aria-hidden style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }}>
      {blobs.map(([c, size, x, y, anim, dur], i) => (
        <div
          key={i}
          style={{
            position: 'absolute',
            left: x,
            top: y,
            width: size,
            height: size,
            borderRadius: '50%',
            background: `radial-gradient(circle at center, ${mix(c, i === 2 ? 22 : 48, 'transparent')} 0%, transparent 66%)`,
            transform: 'translate(-50%,-50%)',
            animation: animate ? `${anim} ${dur}s ease-in-out ${-i * 7}s infinite alternate` : undefined,
          }}
        />
      ))}
      {!preview && (
        <div style={{ position: 'absolute', inset: 0, backgroundImage: GRAIN, opacity: 0.09, mixBlendMode: 'overlay' }} />
      )}
      <div style={{ position: 'absolute', inset: 0, background: 'radial-gradient(ellipse at center, transparent 45%, rgba(0,0,0,0.55) 100%)' }} />
    </div>
  )
}

type LookProps = {
  words: string[]
  /** Index of the word being sung (always valid for `words`). */
  current: number
  palette: Palette
  scale: number
  reduce: boolean
  overlay: boolean
}

/** Content-sized stacking cell: <Fit> measures it, so it must not stretch to the window. */
const cell = { position: 'relative', display: 'grid', placeItems: 'center' } as const

/** 1. Previous words stacked small above; the current word huge and coral below. */
function Ladder({ words, current, palette, scale, reduce }: LookProps) {
  const from = Math.max(0, current - 3)
  const shown = words.slice(from, current + 1).map((w, k) => ({ w, i: from + k }))
  const light = mix(palette.text, 40, '#ffffff')
  return (
    <LayoutGroup>
      <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
        <AnimatePresence mode="popLayout" initial={false}>
          {shown.map(({ w, i }) => {
            const big = i === current
            const age = current - i
            return (
              <motion.div
                key={i}
                layout={!reduce}
                initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: '0.25em' }}
                animate={{ opacity: big ? 1 : Math.max(0.35, 1 - (age - 1) * 0.25), scale: 1, y: 0 }}
                exit={{ opacity: 0, transition: { duration: 0.12 } }}
                transition={reduce ? FADE : SPRING}
                style={{
                  fontSize: big ? fit(w, scale, 86, 34) : fit(w, scale * 0.3, 60, 30),
                  lineHeight: big ? 0.95 : 1.1,
                  letterSpacing: big ? '-0.03em' : '-0.01em',
                  whiteSpace: 'nowrap',
                  // Room for accents above and descenders below the tight 0.95 line box.
                  padding: big ? '0.06em 0 0.12em' : undefined,
                  color: big ? palette.highlight : i % 2 ? light : palette.text,
                  transition: reduce ? 'none' : 'color 240ms ease',
                }}
              >
                {big ? <Pulse>{w}</Pulse> : w}
              </motion.div>
            )
          })}
        </AnimatePresence>
      </div>
    </LayoutGroup>
  )
}

/** 2. One giant cream word with a thick tan extrusion, slight perspective, punch-in zoom. */
function Giant({ words, current, palette, scale, reduce, overlay }: LookProps) {
  const w = words[current]
  return (
    <div style={{ ...cell, perspective: '60cqw' }}>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.div
          key={current}
          initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 1.15, filter: 'blur(8px)' }}
          animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
          exit={{ opacity: 0, transition: { duration: 0.08 } }}
          transition={reduce ? FADE : { type: 'spring', stiffness: 700, damping: 36, mass: 0.6 }}
          style={{ gridArea: '1 / 1' }}
        >
          <div style={{ transform: 'rotateX(14deg)', transformOrigin: '50% 100%' }}>
            <Pulse>
              <div
                style={{
                  fontSize: fit(w, scale, 92, 46),
                  lineHeight: 0.9,
                  letterSpacing: '-0.02em',
                  whiteSpace: 'nowrap',
                  color: palette.text,
                  textShadow: extrusion(palette.accent, overlay),
                  padding: '0.06em 0.06em 0.3em', // room for accents, the extrusion and its floor shadow
                }}
              >
                {w}
              </div>
            </Pulse>
          </div>
        </motion.div>
      </AnimatePresence>
    </div>
  )
}

/** 3. Bold coral word on a slightly rotated amber block that snaps to the word's width. */
function Label({ words, current, palette, scale, reduce }: LookProps) {
  const w = words[current]
  const rotate = (((current * 7 + w.length * 3) % 9) - 4) * 0.5 // -2..2 deg
  return (
    <div style={cell}>
      <Pulse>
        <motion.div
          layout={!reduce}
          initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.97, rotate: 0 }}
          animate={{ opacity: 1, scale: 1, rotate: reduce ? 0 : rotate }}
          transition={reduce ? FADE : SPRING}
          style={{
            fontSize: fit(w, scale, 74, 30),
            background: palette.accent,
            color: palette.highlight,
            padding: '0.04em 0.2em 0.1em',
            borderRadius: '0.06em',
            lineHeight: 1,
            whiteSpace: 'nowrap',
            boxShadow: '0 0.06em 0.2em rgba(0,0,0,0.35)',
            textShadow: 'none',
            margin: '0.12em 0.08em', // room for the rotation and drop shadow
          }}
        >
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={current}
              layout={reduce ? false : 'position'}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, transition: { duration: 0.06 } }}
              transition={FADE}
              style={{ display: 'inline-block', letterSpacing: '-0.02em' }}
            >
              {w}
            </motion.span>
          </AnimatePresence>
        </motion.div>
      </Pulse>
    </div>
  )
}

/** 4. The last two sung words in two big cream rows with a hand-drawn brush underline. */
function Pair({ words, current, palette, scale, reduce }: LookProps) {
  const from = Math.max(0, current - 1)
  const rows = words.slice(from, current + 1).map((w, k) => ({ w, i: from + k }))
  const longest = rows.reduce((a, r) => (r.w.length > a.length ? r.w : a), '')
  const size = fit(longest, scale, 84, 26)
  return (
    <LayoutGroup>
      <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', alignItems: 'center', fontSize: size, paddingTop: '0.06em' }}>
        <AnimatePresence mode="popLayout" initial={false}>
          {rows.map(({ w, i }) => (
            <motion.div
              key={i}
              layout={!reduce}
              initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: '0.2em' }}
              animate={{ opacity: i === current ? 1 : 0.8, scale: 1, y: 0 }}
              exit={{ opacity: 0, transition: { duration: 0.1 } }}
              transition={reduce ? FADE : SPRING}
              style={{ lineHeight: 0.95, letterSpacing: '-0.03em', whiteSpace: 'nowrap', color: palette.text }}
            >
              {i === current ? <Pulse>{w}</Pulse> : w}
            </motion.div>
          ))}
        </AnimatePresence>
        {/* contain: inline-size keeps the brush from widening the measured column; it spans 80% of it. */}
        <div style={{ alignSelf: 'stretch', contain: 'inline-size', display: 'flex', justifyContent: 'center', marginTop: '0.14em' }}>
        <svg viewBox="0 0 200 28" aria-hidden style={{ width: '80%', height: 'auto', overflow: 'visible' }}>
          <motion.path
            key={`a-${current}`}
            d="M6 18 C 48 8, 96 24, 140 14 S 186 10, 194 12"
            fill="none"
            stroke={palette.highlight}
            strokeWidth={7}
            strokeLinecap="round"
            initial={reduce ? false : { pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
          />
          <motion.path
            key={`b-${current}`}
            d="M20 23 C 70 16, 120 26, 178 19"
            fill="none"
            stroke={palette.highlight}
            strokeOpacity={0.55}
            strokeWidth={3}
            strokeLinecap="round"
            initial={reduce ? false : { pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.45, delay: 0.12, ease: [0.22, 1, 0.36, 1] }}
          />
        </svg>
        </div>
      </div>
    </LayoutGroup>
  )
}

/** 5. Current word arrives out of a heavy blur with a soft glow; the previous one blurs away. */
function Blur({ words, current, palette, scale, reduce, overlay }: LookProps) {
  const w = words[current]
  const glow = `0 0 0.18em ${mix(palette.highlight, 55, 'transparent')}, 0 0 0.5em ${mix(palette.accent, 30, 'transparent')}`
  return (
    <div style={cell}>
      {/* popLayout: the fading word leaves the flow so <Fit> sizes only the current one. */}
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.div
          key={current}
          initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 1.08, filter: 'blur(24px)' }}
          animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.96, filter: 'blur(16px)' }}
          transition={reduce ? FADE : { duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
          style={{ gridArea: '1 / 1' }}
        >
          <Pulse>
            <div
              style={{
                fontSize: fit(w, scale, 88, 40),
                lineHeight: 0.95,
                letterSpacing: '-0.03em',
                whiteSpace: 'nowrap',
                color: palette.highlight,
                textShadow: overlay ? `${glow}, ${OVERLAY_SHADOW}` : glow,
                padding: '0.1em 0.18em', // room for the glow
              }}
            >
              {w}
            </div>
          </Pulse>
        </motion.div>
      </AnimatePresence>
    </div>
  )
}

const LOOK_COMPONENTS: Record<Look, (p: LookProps) => ReactNode> = {
  ladder: Ladder,
  giant: Giant,
  label: Label,
  pair: Pair,
  blur: Blur,
}

function Dots({ color, still }: { color: string; still: boolean }) {
  return (
    <div style={{ display: 'flex', gap: '4cqw', padding: '1cqw' }} aria-label="Instrumental">
      {[0, 1, 2].map((i) => (
        <motion.div
          key={i}
          style={{ width: '3cqw', height: '3cqw', borderRadius: '50%', background: color }}
          animate={still ? { opacity: 0.7 } : { opacity: [0.3, 1, 0.3], scale: [0.85, 1.1, 0.85] }}
          transition={still ? undefined : { duration: 1.4, repeat: Infinity, delay: i * 0.18 }}
        />
      ))}
    </div>
  )
}

/** Unsynced lyrics: every line in the Ladder look (small lead-in words, big coral last word). */
function StaticColumn({ lyrics, palette, scale }: { lyrics: Lyrics; palette: Palette; scale: number }) {
  return (
    <div style={{ position: 'absolute', inset: 0, overflowY: 'auto', padding: '80px 8cqw 64px', display: 'flex', flexDirection: 'column', gap: '48px' }}>
      {lyrics.lines.map((l, i) => {
        if (l.gap) return null
        const ws = l.text.split(/\s+/).filter(Boolean).map(clean)
        const last = ws.pop() ?? ''
        return (
          <div key={i} style={{ textAlign: 'center', flexShrink: 0 }}>
            {ws.length > 0 && (
              <div style={{ fontSize: `${3.6 * scale}cqw`, lineHeight: 1.2, color: palette.text, opacity: 0.8 }}>{ws.join(' ')}</div>
            )}
            <div style={{ fontSize: fit(last, scale, 80, 14, Math.min(1, scale)), lineHeight: 1, letterSpacing: '-0.03em', color: palette.highlight, overflowWrap: 'anywhere' }}>
              {last}
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ---------- theme ----------

function Spotlight({ lyrics, track, palette, font, scale, preview = false, overlay: overlayProp }: ThemeProps) {
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const reduce = !!useReducedMotion()
  const audio = useAudioRef()
  const rootRef = useRef<HTMLDivElement>(null)
  const overlay = !!overlayProp || palette.bg === 'transparent'

  // Subtle beat/bass pulse on the current word via a CSS variable (no React re-renders).
  useEffect(() => {
    const el = rootRef.current
    if (!el || preview || reduce) return
    let raf = 0
    const tick = () => {
      const a = audio.current
      el.style.setProperty('--sp-pulse', (1 + 0.035 * a.beat + 0.02 * a.bass).toFixed(4))
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      el.style.removeProperty('--sp-pulse')
    }
  }, [audio, preview, reduce])

  const base = { palette, scale, reduce, overlay }
  let key: string
  let content: ReactNode

  if (preview) {
    key = 'preview'
    content = <Ladder words={['close', 'to', 'you']} current={2} {...base} reduce />
  } else if (!lyrics.synced) {
    key = 'plain'
    content = <StaticColumn lyrics={lyrics} palette={palette} scale={scale} />
  } else if (lineIndex < 0) {
    key = 'intro'
    const title = track?.title ?? '…'
    const words = track?.artist ? [track.artist, title] : [title]
    content = <Ladder words={words} current={words.length - 1} {...base} />
  } else {
    const line = lyrics.lines[lineIndex]
    const words = line && !line.gap ? line.words.map((w) => clean(w.text)) : []
    if (!line || line.gap || words.length === 0) {
      key = `gap-${lineIndex}`
      content = <Dots color={palette.text} still={reduce} />
    } else {
      const look = lookFor(lineIndex, lyrics)
      const LookC = LOOK_COMPONENTS[look]
      key = `${lineIndex}-${look}`
      content = <LookC words={words} current={Math.min(words.length - 1, Math.max(0, wordIndex))} {...base} />
    }
  }

  return (
    // Outer element defines the size container; cq units resolve against it on descendants.
    <div ref={rootRef} style={{ position: 'absolute', inset: 0, overflow: 'hidden', containerType: 'size' }}>
      <style>{KEYFRAMES}</style>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          overflow: 'hidden',
          background: palette.bg,
          color: palette.text,
          fontFamily: font,
          textShadow: overlay ? OVERLAY_SHADOW : undefined,
          WebkitFontSmoothing: 'antialiased',
        }}
      >
        {!overlay && <Backdrop palette={palette} animate={!preview && !reduce} preview={preview} />}
        {key === 'plain' ? (
          content
        ) : (
          <div style={{ position: 'absolute', inset: 0 }}>
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.div
                key={key}
                initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.97 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, transition: { duration: 0.12 } }}
                transition={reduce ? FADE : SPRING}
                style={{ position: 'absolute', inset: 0, overflow: 'visible' }}
              >
                {/* Measures the real rendered word(s) and shrinks them to stay inside the window. */}
                <Fit padTop={preview ? '6cqh' : 'calc(var(--top-bar, 56px) + 3cqh)'} padX="6cqw" padBottom="6cqh" headroom={1.1}>
                  {content}
                </Fit>
              </motion.div>
            </AnimatePresence>
          </div>
        )}
      </div>
    </div>
  )
}

const spotlight: ThemeDef = {
  id: 'spotlight',
  name: 'Spotlight',
  blurb: 'One huge word at a time over drifting colour blobs, switching between ladder, 3D block, label, brush and blur looks every line.',
  font: "'Archivo Black', system-ui",
  palette: {
    bg: '#151014',
    text: '#f3e6d4',
    highlight: '#ff6a4d',
    secondary: 'rgba(243,230,212,0.6)',
    accent: '#f2a33a',
  },
  Component: Spotlight,
}

export default spotlight
