import { motion, useReducedMotion } from '../lib/motion'
import { useId } from 'react'
import { useLyricCursor, useNow } from '../lib/clock'
import type { Line, Palette, ThemeDef, ThemeProps, Track } from '../lib/types'

// Arc the current line rides on: upper part of a circle (r 60) around the record (r 50), 160°→20°.
const ARC_R = 60
const ARC_FROM = { x: 50 + ARC_R * Math.cos((160 * Math.PI) / 180), y: 50 - ARC_R * Math.sin((160 * Math.PI) / 180) }
const ARC_TO = { x: 50 + ARC_R * Math.cos((20 * Math.PI) / 180), y: 50 - ARC_R * Math.sin((20 * Math.PI) / 180) }
const ARC_D = `M ${ARC_FROM.x.toFixed(2)} ${ARC_FROM.y.toFixed(2)} A ${ARC_R} ${ARC_R} 0 0 1 ${ARC_TO.x.toFixed(2)} ${ARC_TO.y.toFixed(2)}`
const ARC_LEN = (140 / 360) * 2 * Math.PI * ARC_R

function Record({ track, palette, spin }: { track: Track | null; palette: Palette; spin: boolean }) {
  return (
    <div style={{ position: 'absolute', inset: 0, borderRadius: '50%', boxShadow: '0 1.5cqmin 4cqmin rgba(0,0,0,0.35)' }}>
      <motion.div
        style={{
          position: 'absolute',
          inset: 0,
          borderRadius: '50%',
          background: 'repeating-radial-gradient(circle at 50% 50%, #121212 0 0.35%, #1d1d1d 0.35% 0.9%)',
        }}
        animate={spin ? { rotate: 360 } : undefined}
        transition={spin ? { duration: 1.8, ease: 'linear', repeat: Infinity } : undefined}
      >
        {/* Label: album art, or a printed label with the title. */}
        <div
          style={{
            position: 'absolute',
            inset: '33%',
            borderRadius: '50%',
            overflow: 'hidden',
            background: palette.accent,
            display: 'grid',
            placeItems: 'center',
          }}
        >
          {track?.artUrl ? (
            <img src={track.artUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          ) : (
            <div style={{ fontSize: '2.4cqmin', color: palette.text, textAlign: 'center', padding: '0 12%', lineHeight: 1.1 }}>
              {track?.title}
            </div>
          )}
          <div style={{ position: 'absolute', width: '7%', height: '7%', borderRadius: '50%', background: palette.bg === 'transparent' ? '#000' : palette.bg }} />
        </div>
      </motion.div>
      {/* Fixed light reflection: does not spin with the record. */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          borderRadius: '50%',
          background:
            'conic-gradient(from 20deg, transparent 0 8%, rgba(255,255,255,0.13) 13%, transparent 20% 52%, rgba(255,255,255,0.1) 62%, transparent 70%)',
          WebkitMaskImage: 'radial-gradient(circle, transparent 33%, #000 34%)',
          maskImage: 'radial-gradient(circle, transparent 33%, #000 34%)',
        }}
      />
    </div>
  )
}

/** Big readable line with a left-to-right ink fill per word. */
function FillLine({ line, palette, size, live, wordIndex }: { line: Line; palette: Palette; size: string; live: boolean; wordIndex: number }) {
  const t = useNow(live)
  return (
    <div style={{ fontSize: size, lineHeight: 1.12, textAlign: 'center', textWrap: 'balance' }}>
      {line.words.map((w, i) => {
        const p = live ? Math.max(0, Math.min(1, (t - w.start) / Math.max(1, w.end - w.start))) : i <= wordIndex ? 1 : 0
        const pct = (p * 100).toFixed(1)
        return (
          <span key={i}>
            <span
              style={{
                backgroundImage: `linear-gradient(90deg, ${palette.highlight} ${pct}%, ${palette.secondary} ${pct}%)`,
                WebkitBackgroundClip: 'text',
                backgroundClip: 'text',
                color: 'transparent',
              }}
            >
              {w.text}
            </span>{' '}
          </span>
        )
      })}
    </div>
  )
}

function Vinyl({ lyrics, track, palette, font, scale, preview }: ThemeProps) {
  const { lineIndex, wordIndex } = useLyricCursor(lyrics)
  const reduce = !!useReducedMotion()
  const transparent = palette.bg === 'transparent'
  const arcId = `vinyl-arc-${useId().replace(/:/g, '')}`
  const line = lyrics.lines[lineIndex]
  const shadow = transparent ? 'drop-shadow(0 2px 6px rgba(0,0,0,0.7))' : undefined

  // Arc words: the current line lit as it is sung; otherwise a caption.
  let arcWords: { text: string; lit: boolean }[]
  if (!lyrics.synced || lineIndex < 0) arcWords = [{ text: track?.title ?? '', lit: true }]
  else if (line.gap) arcWords = [{ text: '• • •', lit: false }]
  else arcWords = line.words.map((w, i) => ({ text: w.text, lit: i <= wordIndex }))
  const arcText = arcWords.map((w) => w.text).join(' ')
  const arcSize = Math.min(7.5, (ARC_LEN * 0.92) / Math.max(1, arcText.length * 0.52))

  // Tonearm drifts inward as the song goes on.
  const durationMs = track?.durationMs || lyrics.lines.at(-1)?.end || 1
  const armAngle = Math.min(1, Math.max(0, (line?.start ?? 0) / durationMs)) * 20

  const bigSize = `min(${(4.6 * scale).toFixed(2)}cqw, ${(7.5 * scale).toFixed(2)}cqh)`
  const record = `min(66cqh, 56cqw)`

  return (
    <div style={{ position: 'absolute', inset: 0, containerType: 'size', overflow: 'hidden' }}>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: transparent
            ? 'transparent'
            : `radial-gradient(120% 80% at 50% 100%, color-mix(in srgb, ${palette.highlight} 10%, ${palette.bg}), ${palette.bg})`,
          fontFamily: font,
          color: palette.text,
          filter: shadow,
        }}
      >
        {/* Big readable line on top. */}
        <div
          style={{
            position: 'absolute',
            top: '6cqh',
            left: '8cqw',
            right: '8cqw',
            height: '26cqh',
            display: 'grid',
            placeItems: 'center',
          }}
        >
          {lyrics.synced && line && !line.gap ? (
            <FillLine key={lineIndex} line={line} palette={palette} size={bigSize} live={!preview} wordIndex={wordIndex} />
          ) : (
            <div style={{ fontSize: bigSize, textAlign: 'center', color: palette.secondary, fontStyle: 'italic' }}>
              {!lyrics.synced ? 'no synced lyrics' : line?.gap ? '♪' : track?.artist}
            </div>
          )}
        </div>

        {/* Record, arc and tonearm share one square box. */}
        <div
          style={{
            position: 'absolute',
            left: '50%',
            top: '46cqh',
            width: record,
            height: record,
            transform: 'translateX(-50%)',
          }}
        >
          <Record track={track} palette={palette} spin={!reduce && !preview} />
          <svg viewBox="0 0 100 100" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible' }} aria-hidden>
            <path id={arcId} d={ARC_D} fill="none" />
            <text fontSize={arcSize} textAnchor="middle" style={{ fontFamily: font }}>
              <textPath href={`#${arcId}`} startOffset="50%">
                {arcWords.map((w, i) => (
                  <tspan key={i} fill={w.lit ? palette.highlight : palette.secondary} style={{ transition: 'fill 160ms' }}>
                    {(i ? ' ' : '') + w.text}
                  </tspan>
                ))}
              </textPath>
            </text>
            {/* Tonearm, pivot off to the lower right. */}
            <g transform={`rotate(${armAngle.toFixed(2)} 116 58)`} style={{ transition: reduce ? undefined : 'transform 1.2s ease' }}>
              <line x1="116" y1="58" x2="91" y2="82" stroke="#d8d0c2" strokeWidth="2.2" strokeLinecap="round" />
              <rect x="86" y="80" width="8" height="4.5" rx="1" fill="#2a2a2a" transform="rotate(-42 90 82)" />
            </g>
            <circle cx="116" cy="58" r="5" fill="#2a2a2a" stroke="#d8d0c2" strokeWidth="1.2" />
          </svg>
        </div>
      </div>
    </div>
  )
}

const vinyl: ThemeDef = {
  id: 'vinyl',
  name: 'Vinyl',
  blurb: 'A spinning record with the line curving over it',
  palette: { bg: '#f1e6d2', text: '#1d1a17', highlight: '#ff5a36', secondary: '#9b8f80', accent: '#e3a72f' },
  font: "'Fraunces', Georgia, serif",
  Component: Vinyl,
}

export default vinyl
