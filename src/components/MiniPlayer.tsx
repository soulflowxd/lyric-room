import * as Tooltip from '@radix-ui/react-tooltip'
import { clsx } from 'clsx'
import { Maximize2, Pause, Play, SkipBack, SkipForward } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useState, type PointerEvent, type ReactNode } from 'react'
import { useLyricCursor } from '../lib/clock'
import type { Transport } from '../lib/control'
import { desktop, miniShortcut } from '../lib/desktop'
import type { Lyrics, Track } from '../lib/types'

const SPRING = { type: 'spring', stiffness: 420, damping: 36 } as const

function MiniButton({
  label,
  reason,
  onClick,
  children,
}: {
  label: string
  /** Set when disabled: shown in the tooltip. */
  reason: string | null
  onClick: () => void
  children: ReactNode
}) {
  const disabled = reason !== null
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-disabled={disabled || undefined}
          onClick={disabled ? undefined : onClick}
          className={clsx(
            'grid size-8 shrink-0 place-items-center rounded-lg text-sm outline-none focus-visible:ring-2 focus-visible:ring-white/60',
            disabled ? 'cursor-not-allowed text-white/30' : 'press text-white/80 hover:bg-white/10 hover:text-white',
          )}
        >
          {children}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          sideOffset={4}
          className="z-50 max-w-56 rounded-lg border border-white/10 bg-[rgb(28_28_28)] px-2 py-1 text-xs text-white"
        >
          {disabled ? `${label} · ${reason}` : label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

/** The line being sung, or a placeholder before the first line, in gaps, or for unsynced lyrics. */
function CurrentLine({ lyrics, fallback }: { lyrics: Lyrics | null; fallback: string }) {
  const reduce = useReducedMotion()
  const cursor = useLyricCursor(lyrics ?? EMPTY)
  const line = lyrics?.synced ? lyrics.lines[cursor.lineIndex] : undefined
  const text = !lyrics ? fallback : !lyrics.synced ? "These lyrics aren't time-synced" : !line ? '♪' : line.gap ? '• • •' : line.text
  const key = lyrics?.synced ? cursor.lineIndex : text
  return (
    <div className="relative min-h-12 overflow-hidden" aria-live="polite">
      <AnimatePresence initial={false} mode="popLayout">
        <motion.p
          key={key}
          dir="auto"
          initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.97 }}
          transition={reduce ? { duration: 0.12 } : SPRING}
          className="line-clamp-2 origin-left text-base leading-6 font-semibold text-white"
        >
          {text}
        </motion.p>
      </AnimatePresence>
    </div>
  )
}

const EMPTY: Lyrics = { lines: [], synced: false, wordLevel: false, source: 'demo' }

/**
 * The miniplayer: a small always-on-top card (the backend sizes and places the window).
 * Drag anywhere that isn't a button to move it; double-click or the expand button goes back.
 */
export function MiniPlayer({
  track,
  lyrics,
  message,
  font,
  t,
  getPosition,
}: {
  track: Track
  lyrics: Lyrics | null
  /** Shown instead of a lyric when there are none (loading, missing, instrumental…). */
  message: string | null
  font: string
  t: Transport
  getPosition: () => number
}) {
  const [pos, setPos] = useState(getPosition)
  useEffect(() => {
    const id = setInterval(() => setPos(getPosition()), 250)
    return () => clearInterval(id)
  }, [getPosition])
  const progress = Math.min(1, Math.max(0, pos / Math.max(1, t.durationMs)))
  const expand = () => desktop.setMini(false).catch(console.error)

  const startDrag = (e: PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return
    // The drag swallows the mouse-up, so no dblclick event arrives: treat a second press as one.
    if (e.detail === 2) return expand()
    if (e.detail > 2) return
    void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => getCurrentWindow().startDragging()).catch(() => {})
  }

  return (
    <Tooltip.Provider delayDuration={400}>
      <section
        aria-label="Miniplayer"
        onPointerDown={startDrag}
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest('button')) expand()
        }}
        className="fixed inset-0 flex cursor-default gap-4 overflow-hidden rounded-3xl border border-white/10 bg-[rgb(20_20_20)] p-4 text-white"
      >
        {/* Inner radius 8 = card radius 24 minus its 16 padding. */}
        <div className="size-28 shrink-0 overflow-hidden rounded-lg bg-white/5">
          {track.artUrl && <img src={track.artUrl} alt="" draggable={false} className="size-full object-cover" />}
        </div>

        <div className="flex min-w-0 flex-1 flex-col justify-between">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1 truncate pt-1 text-xs leading-4 text-white/60">
              <span className="font-medium text-white/80">{track.title}</span>
              {track.artist ? ` · ${track.artist}` : ''}
            </div>
            <Tooltip.Root>
              <Tooltip.Trigger asChild>
                <button
                  type="button"
                  aria-label="Back to the full window"
                  onClick={expand}
                  className="press grid size-6 shrink-0 place-items-center rounded-sm text-xs text-white/60 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/60"
                >
                  <Maximize2 className="size-[1em]" aria-hidden />
                </button>
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Content
                  sideOffset={4}
                  className="z-50 rounded-lg border border-white/10 bg-[rgb(28_28_28)] px-2 py-1 text-xs text-white"
                >
                  Back to the full window ({miniShortcut})
                </Tooltip.Content>
              </Tooltip.Portal>
            </Tooltip.Root>
          </div>

          <div style={{ fontFamily: font }}>
            <CurrentLine lyrics={lyrics} fallback={message ?? 'No lyrics for this one'} />
          </div>

          <div className="flex items-center gap-1">
            <MiniButton label="Previous" reason={t.canPrevious ? null : t.previousReason} onClick={t.previous}>
              <SkipBack className="size-[1em]" fill="currentColor" aria-hidden />
            </MiniButton>
            <MiniButton
              label={t.playing ? 'Pause' : 'Play'}
              reason={t.canToggle ? null : (t.disabledReason ?? "Spotify doesn't allow that right now")}
              onClick={t.toggle}
            >
              {t.playing ? (
                <Pause className="size-[1em]" fill="currentColor" aria-hidden />
              ) : (
                <Play className="size-[1em]" fill="currentColor" aria-hidden />
              )}
            </MiniButton>
            <MiniButton label="Next" reason={t.canNext ? null : t.nextReason} onClick={t.next}>
              <SkipForward className="size-[1em]" fill="currentColor" aria-hidden />
            </MiniButton>
            <div
              className="ml-2 h-1 flex-1 overflow-hidden rounded-sm bg-white/15"
              role="progressbar"
              aria-label="Song position"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progress * 100)}
            >
              <div className="h-full origin-left bg-white/80" style={{ transform: `scaleX(${progress})` }} />
            </div>
          </div>
        </div>
      </section>
    </Tooltip.Provider>
  )
}
