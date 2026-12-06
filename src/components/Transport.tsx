import * as Slider from '@radix-ui/react-slider'
import * as Tooltip from '@radix-ui/react-tooltip'
import { clsx } from 'clsx'
import { Pause, Play, SkipBack, SkipForward } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import type { Transport } from '../lib/control'

/** m:ss (h:mm:ss past an hour) for a song position. */
function clockText(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

function ControlButton({
  label,
  reason,
  onClick,
  children,
  big,
}: {
  label: string
  /** Set when disabled: shown in the tooltip. */
  reason: string | null
  onClick: () => void
  children: ReactNode
  big?: boolean
}) {
  const disabled = reason !== null
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        {/* aria-disabled instead of disabled, so the tooltip can still explain why. */}
        <button
          type="button"
          aria-label={label}
          aria-disabled={disabled || undefined}
          onClick={disabled ? undefined : onClick}
          className={clsx(
            'grid shrink-0 place-items-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-white/60',
            big ? 'size-10 text-xl' : 'size-8 text-base',
            disabled ? 'cursor-not-allowed text-white/30' : 'press text-white/80 hover:bg-white/10 hover:text-white',
          )}
        >
          {children}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content sideOffset={8} className="glass z-50 max-w-64 rounded-lg px-2 py-1 text-xs text-white">
          {disabled ? `${label} · ${reason}` : label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

/** A committed seek is shown until the clock gets there (or this long), so the thumb doesn't snap back. */
const SETTLE_MS = 2000

/**
 * Previous / play-pause / next and a scrubbable progress bar. Seeks once on release (or per
 * key press), never continuously while dragging.
 */
export function TransportBar({
  t,
  getPosition,
  visible,
  onReconnect,
}: {
  t: Transport
  getPosition: () => number
  visible: boolean
  /** Starts the Spotify sign-in again (main window only). */
  onReconnect?: () => void
}) {
  const [pos, setPos] = useState(getPosition)
  const [drag, setDrag] = useState<number | null>(null)
  const [settle, setSettle] = useState<{ value: number; at: number } | null>(null)

  useEffect(() => {
    if (!visible) return
    const tick = () => {
      const p = getPosition()
      setPos(p)
      setSettle((s) => (s && (Math.abs(p - s.value) < 1500 || Date.now() - s.at > SETTLE_MS) ? null : s))
    }
    const id = setInterval(tick, 250)
    return () => clearInterval(id)
  }, [getPosition, visible])

  const duration = Math.max(1, t.durationMs)
  const shown = Math.min(duration, drag ?? settle?.value ?? pos)
  const seekText = t.seekReason ? `Seek · ${t.seekReason}` : undefined

  return (
    <div
      className={clsx(
        'fixed bottom-4 left-1/2 z-30 flex w-[min(560px,calc(100vw-32px))] -translate-x-1/2 flex-col items-center gap-2 transition-opacity duration-300',
        visible ? 'opacity-100' : 'pointer-events-none opacity-0',
      )}
    >
      {t.error && (
        <p role="status" className="glass rounded-full px-4 py-1 text-xs text-white">
          {t.error}
        </p>
      )}
      <Tooltip.Provider delayDuration={400}>
        {/* Outer radius 16, padding 8 → buttons use radius 8. */}
        <div
          role="group"
          aria-label="Playback"
          className="glass flex w-full items-center gap-2 rounded-2xl p-2 text-sm text-white"
        >
          <ControlButton label="Previous" reason={t.canPrevious ? null : t.previousReason} onClick={t.previous}>
            <SkipBack className="size-[1em]" fill="currentColor" aria-hidden />
          </ControlButton>
          <ControlButton
            label={t.playing ? 'Pause (Space)' : 'Play (Space)'}
            reason={t.canToggle ? null : t.disabledReason ?? "Spotify doesn't allow that right now"}
            onClick={t.toggle}
            big
          >
            {t.playing ? (
              <Pause className="size-[1em]" fill="currentColor" aria-hidden />
            ) : (
              <Play className="size-[1em]" fill="currentColor" aria-hidden />
            )}
          </ControlButton>
          <ControlButton label="Next" reason={t.canNext ? null : t.nextReason} onClick={t.next}>
            <SkipForward className="size-[1em]" fill="currentColor" aria-hidden />
          </ControlButton>

          <span className="w-10 shrink-0 text-right text-xs text-white/70 tabular-nums">{clockText(shown)}</span>
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <Slider.Root
                className={clsx(
                  'relative flex h-8 min-w-0 grow touch-none items-center select-none',
                  !t.canSeek && 'cursor-not-allowed opacity-50',
                )}
                min={0}
                max={duration}
                step={1000}
                value={[shown]}
                disabled={!t.canSeek}
                onValueChange={([v]) => setDrag(v)}
                onValueCommit={([v]) => {
                  setDrag(null)
                  setSettle({ value: v, at: Date.now() })
                  t.seekTo(v)
                }}
                aria-label="Song position"
              >
                <Slider.Track className="relative h-1 grow rounded-full bg-white/20">
                  <Slider.Range className="absolute h-full rounded-full bg-white" />
                </Slider.Track>
                <Slider.Thumb
                  aria-label="Song position"
                  aria-valuetext={`${clockText(shown)} of ${clockText(duration)}`}
                  className="block size-4 rounded-full bg-white shadow outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                />
              </Slider.Root>
            </Tooltip.Trigger>
            {seekText && (
              <Tooltip.Portal>
                <Tooltip.Content sideOffset={8} className="glass z-50 max-w-64 rounded-lg px-2 py-1 text-xs text-white">
                  {seekText}
                </Tooltip.Content>
              </Tooltip.Portal>
            )}
          </Tooltip.Root>
          <span className="w-10 shrink-0 text-xs text-white/70 tabular-nums">{clockText(duration)}</span>

          {t.needsReconnect && onReconnect && (
            <button
              type="button"
              onClick={onReconnect}
              className="press shrink-0 rounded-lg bg-white px-2 py-1 text-xs font-medium text-black outline-none hover:bg-white/90 focus-visible:ring-2 focus-visible:ring-white/60"
            >
              Reconnect
            </button>
          )}
        </div>
      </Tooltip.Provider>
    </div>
  )
}
