import { motion, useReducedMotion } from '../lib/motion'
import { progress, useLyricCursor, useNow } from '../lib/clock'
import { useSeekLine } from '../lib/seekLine'
import type { Line, Palette, ThemeDef, ThemeProps } from '../lib/types'

type Row = { kind: 'comment'; text: string } | { kind: 'blank' } | { kind: 'lyric'; line: Line; index: number }

const display = (line: Line) => line.words.map((w) => w.text).join(' ') || line.text
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')

/** How many characters of the line's display string are revealed at time t. */
function revealCount(line: Line, t: number): number {
  let n = 0
  for (let i = 0; i < line.words.length; i++) {
    const w = line.words[i]
    const sep = i < line.words.length - 1 ? 1 : 0
    if (t >= w.end) {
      n += w.text.length + sep
      continue
    }
    if (t >= w.start) n += Math.round(progress(t, w.start, w.end) * w.text.length)
    break
  }
  return n
}

function Cursor({ palette }: { palette: Palette }) {
  const reduce = useReducedMotion()
  return (
    <motion.span
      aria-hidden
      animate={reduce ? { opacity: 1 } : { opacity: [1, 0] }}
      transition={{ duration: 0.55, repeat: Infinity, repeatType: 'reverse', ease: (p: number) => (p < 0.5 ? 0 : 1) }}
      style={{
        display: 'inline-block',
        width: '0.6em',
        height: '1.15em',
        marginLeft: '0.05em',
        verticalAlign: 'text-bottom',
        background: palette.highlight,
      }}
    />
  )
}

function Statement({ text, palette, closed }: { text: string; palette: Palette; closed?: boolean }) {
  return (
    <>
      <span style={{ color: palette.accent }}>sing</span>
      <span style={{ color: palette.secondary }}>(</span>
      <span style={{ color: palette.text }}>"{esc(text)}</span>
      {closed && (
        <>
          <span style={{ color: palette.text }}>"</span>
          <span style={{ color: palette.secondary }}>);</span>
        </>
      )}
    </>
  )
}

/** The line being typed right now: re-renders every frame to reveal characters as each word is sung. */
function CurrentRow({ line, palette }: { line: Line; palette: Palette }) {
  const t = useNow()
  const full = display(line)
  const n = revealCount(line, t)
  const done = n >= full.length && t >= (line.words.at(-1)?.end ?? line.start)
  return (
    <>
      <Statement text={full.slice(0, n)} palette={palette} closed={done} />
      <Cursor palette={palette} />
    </>
  )
}

function Terminal({ lyrics, track, palette, font, scale, overlay, preview }: ThemeProps) {
  const { lineIndex } = useLyricCursor(lyrics)
  const synced = lyrics.synced
  const seekLine = useSeekLine(lyrics, preview)

  const header: Row[] = [
    { kind: 'comment', text: track ? `// ${track.title} — ${track.artist}` : '// waiting for music' },
    { kind: 'blank' },
  ]
  const upto = synced ? lineIndex : lyrics.lines.length - 1
  const lyricRows: Row[] = lyrics.lines.slice(0, upto + 1).map((line, index) => ({ kind: 'lyric', line, index }))
  // Keep the DOM small: only the tail is visible anyway.
  const rows = [...header, ...lyricRows].slice(-40)
  const firstNumber = header.length + lyricRows.length - rows.length + 1

  const fontSize = `calc(min(3cqw, 5.4cqh) * ${scale})`
  const shadow = overlay ? '0 2px 12px rgba(0,0,0,0.75)' : undefined

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        containerType: 'size',
        background: palette.bg,
        fontFamily: font,
        textShadow: shadow,
        color: palette.text,
      }}
    >
      {/* cq units only resolve against an ANCESTOR container, so sizing lives on this inner wrapper.
          At full size, leave room for the app's auto-hiding 56px top bar. */}
      <div style={{ position: 'absolute', inset: 0, top: preview ? 0 : 'var(--top-bar, 56px)', fontSize, lineHeight: 1.6 }}>
        {/* Editor tab strip */}
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            height: '8cqh',
            display: 'flex',
            alignItems: 'center',
            gap: '1.6cqw',
            padding: '0 2.4cqw',
            borderBottom: `1px solid color-mix(in srgb, ${palette.secondary} 25%, transparent)`,
            fontSize: `calc(min(2.2cqw, 3.6cqh) * ${scale})`,
            color: palette.secondary,
          }}
        >
          <span style={{ color: palette.text }}>{(track?.title ?? 'untitled').toLowerCase().replace(/\s+/g, '_')}.lyr</span>
          <span>{lyrics.wordLevel ? 'word-synced' : synced ? 'line-synced' : 'plain'}</span>
        </div>

        <div
          style={{
            position: 'absolute',
            top: '8cqh',
            left: 0,
            right: 0,
            bottom: 0,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: synced ? 'flex-end' : 'flex-start',
            // The current line is the last row. Anchor its bottom edge ~88% down the editor area
            // (80% in thumbnails) so most of the screen shows previous lines above it.
            // Editor area = root height - 56px top-bar offset (full size only) - 8cqh tab strip.
            paddingBottom: synced ? (preview ? 'calc(92cqh * 0.2)' : 'calc((92cqh - var(--top-bar, 56px)) * 0.12)') : '2cqh',
            paddingTop: '2cqh',
            overflow: 'hidden',
          }}
        >
          {rows.map((row, i) => {
            const num = firstNumber + i
            const isCurrent = synced && row.kind === 'lyric' && row.index === lineIndex
            return (
              <div
                key={row.kind === 'lyric' ? `l${row.index}` : `h${i}`}
                {...seekLine(row.kind === 'lyric' ? row.index : -1)}
                style={{
                  display: 'flex',
                  gap: '2.4cqw',
                  paddingLeft: '1.6cqw',
                  paddingRight: '2.4cqw',
                  background: isCurrent ? `color-mix(in srgb, ${palette.highlight} 8%, transparent)` : undefined,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                <span
                  aria-hidden
                  style={{
                    width: '3ch',
                    flexShrink: 0,
                    textAlign: 'right',
                    color: isCurrent ? palette.text : palette.secondary,
                    opacity: isCurrent ? 1 : 0.6,
                  }}
                >
                  {num}
                </span>
                <span style={{ minWidth: 0 }}>
                  {row.kind === 'comment' && <span style={{ color: palette.secondary, fontStyle: 'italic' }}>{row.text}</span>}
                  {row.kind === 'blank' && (synced && lineIndex === -1 ? <Cursor palette={palette} /> : ' ')}
                  {row.kind === 'lyric' &&
                    (row.line.gap ? (
                      <span style={{ color: palette.secondary, fontStyle: 'italic' }}>
                        // ~ instrumental ~
                        {isCurrent && <Cursor palette={palette} />}
                      </span>
                    ) : isCurrent ? (
                      <CurrentRow line={row.line} palette={palette} />
                    ) : (
                      <span style={{ opacity: synced ? 0.55 : 1 }}>
                        <Statement text={display(row.line)} palette={palette} closed />
                      </span>
                    ))}
                </span>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

const terminal: ThemeDef = {
  id: 'terminal',
  name: 'Terminal',
  blurb: 'Typed out in a code editor, one keystroke per syllable.',
  font: "'JetBrains Mono Variable', ui-monospace, monospace",
  palette: { bg: '#0d1017', text: '#c9d1d9', highlight: '#ff5f56', secondary: '#5c6773', accent: '#c792ea' },
  Component: Terminal,
}

export default terminal
