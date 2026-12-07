import { clsx } from 'clsx'
import { Check, Play } from 'lucide-react'
import { motion } from 'motion/react'
import { useMemo, useState } from 'react'
import { ClockProvider } from '../lib/clock'
import { useGalleryLive, useInView, useStaggeredMount } from '../lib/galleryLive'
import { SeekLineProvider } from '../lib/seekLine'
import type { Lyrics, Palette, ThemeDef, Track, VisualizerDef } from '../lib/types'
import { THEMES } from '../themes'
import { VISUALIZERS } from '../visualizers'

type Props = {
  lyrics: Lyrics
  track: Track
  /** Palette resolver so each thumbnail shows the colours it would really use. */
  paletteFor: (theme: ThemeDef) => Palette
  vizPalette: Palette
  fontFor: (theme: ThemeDef) => string
  themeId: string
  visualizerId: string | null
  onTheme: (id: string) => void
  onVisualizer: (id: string | null) => void
  /** Start an automatic tour through every style. */
  onTour: () => void
}

function Tile({
  selected,
  label,
  blurb,
  onClick,
  bg,
  root,
  eager = false,
  children,
}: {
  selected: boolean
  label: string
  blurb: string
  onClick: () => void
  /** Placeholder colour shown until (and behind) the live preview. */
  bg: string
  /** The library's scroll box: previews only run while their tile is in (or near) view there. */
  root: Element | null
  /** Cheap, static content: show it straight away. */
  eager?: boolean
  children: React.ReactNode
}) {
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const live = useGalleryLive()
  const inView = useInView(box, root)
  // Live previews are heavy (rAF loops, text fitting): mount them one per frame, only once the
  // pop-up has finished opening and only while visible; unmount them the moment it starts closing.
  const mounted = useStaggeredMount(live && inView && !eager)
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      title={blurb}
      className={clsx(
        'press group flex flex-col gap-2 rounded-2xl p-2 text-left outline-none',
        'hover:bg-white/5 focus-visible:ring-2 focus-visible:ring-white/60',
        selected && 'bg-white/10',
      )}
    >
      {/* Outer radius 16, padding 8 → inner radius 8. Strict containment keeps each preview's
          per-frame layout work (text fitting) inside its own box instead of re-laying out the page. */}
      <div
        ref={setBox}
        style={{ background: bg }}
        className={clsx(
          'relative aspect-[16/10] w-full overflow-hidden rounded-lg border [contain:strict]',
          selected ? 'border-white/70' : 'border-white/10',
        )}
      >
        {eager ? (
          children
        ) : (
          mounted && (
            <motion.div className="absolute inset-0" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.2 }}>
              {children}
            </motion.div>
          )
        )}
      </div>
      <div className="flex items-center gap-2 px-1 text-sm text-white/90">
        {selected && <Check className="size-[1em]" aria-hidden />}
        <span className="truncate">{label}</span>
      </div>
    </button>
  )
}

/** How long each sample line plays in the thumbnails. */
const SAMPLE_MS = 4000

/**
 * Thumbnails get their own clock that loops through sung lines (never an instrumental gap),
 * so every tile always shows what the style really looks like with words on screen.
 */
function useSampleClock(lyrics: Lyrics) {
  return useMemo(() => {
    const lines = lyrics.synced ? lyrics.lines.filter((l) => !l.gap && l.words.length > 0) : []
    if (!lines.length) return () => 0
    return () => {
      const t = performance.now()
      const line = lines[Math.floor(t / SAMPLE_MS) % lines.length]
      const span = Math.max(1, Math.min(line.end - line.start, SAMPLE_MS - 400))
      // Play through the line's words, then hold the end briefly.
      return line.start + Math.min(span - 1, ((t % SAMPLE_MS) / (SAMPLE_MS - 400)) * span)
    }
  }, [lyrics])
}

export function Gallery(p: Props) {
  const sampleClock = useSampleClock(p.lyrics)
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const vizBg = p.vizPalette.bg === 'transparent' ? '#101014' : p.vizPalette.bg
  return (
    <ClockProvider value={sampleClock}>
    <div ref={setScroller} className="flex max-h-[min(80vh,calc(100vh-96px))] flex-col gap-4 overflow-y-auto p-4 pt-6">
      <section>
        <div className="flex items-center justify-between gap-4 px-2 pr-12 pb-2">
          <h2 className="text-xs font-medium tracking-wide text-white/50 uppercase">Lyric style</h2>
          <button
            type="button"
            onClick={p.onTour}
            className="press flex items-center gap-2 rounded-full bg-white/10 px-4 py-1 text-xs text-white outline-none hover:bg-white/20 focus-visible:ring-2 focus-visible:ring-white/60"
          >
            <Play className="size-[1em]" aria-hidden />
            Preview all styles
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
          {THEMES.map((t) => {
            const pal = p.paletteFor(t)
            const bg = pal.bg === 'transparent' ? '#101014' : pal.bg
            return (
              <Tile
                key={t.id}
                selected={t.id === p.themeId}
                label={t.name}
                blurb={t.blurb}
                onClick={() => p.onTheme(t.id)}
                bg={bg}
                root={scroller}
              >
                <div className="absolute inset-0" style={{ background: bg }}>
                  {/* Thumbnails sit inside a button: their lines must never seek. */}
                  <SeekLineProvider value={null}>
                    <t.Component lyrics={p.lyrics} track={p.track} palette={pal} font={p.fontFor(t)} scale={1} preview />
                  </SeekLineProvider>
                </div>
              </Tile>
            )
          })}
        </div>
      </section>
      <section>
        <h2 className="px-2 pb-2 text-xs font-medium tracking-wide text-white/50 uppercase">
          Background visualizer · reacts to your system audio
        </h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
          <Tile
            selected={p.visualizerId === null}
            label="None"
            blurb="Just the lyric style's own background"
            onClick={() => p.onVisualizer(null)}
            bg={vizBg}
            root={scroller}
            eager
          >
            <div className="absolute inset-0 grid place-items-center text-xs text-white/40" style={{ background: p.vizPalette.bg }}>
              off
            </div>
          </Tile>
          {VISUALIZERS.map((v: VisualizerDef) => (
            <Tile
              key={v.id}
              selected={v.id === p.visualizerId}
              label={v.name}
              blurb={v.blurb}
              onClick={() => p.onVisualizer(v.id)}
              bg={vizBg}
              root={scroller}
            >
              <div className="absolute inset-0" style={{ background: p.vizPalette.bg }}>
                <v.Component palette={p.vizPalette} preview />
              </div>
            </Tile>
          ))}
        </div>
      </section>
    </div>
    </ClockProvider>
  )
}
