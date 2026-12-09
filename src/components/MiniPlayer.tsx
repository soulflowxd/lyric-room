import * as Popover from '@radix-ui/react-popover'
import * as Tooltip from '@radix-ui/react-tooltip'
import { clsx } from 'clsx'
import { Check, Maximize2, Pause, Play, RefreshCw, SkipBack, SkipForward } from 'lucide-react'
import { useEffect, useState, type PointerEvent, type ReactNode } from 'react'
import type { Transport } from '../lib/control'
import { desktop, miniShortcut } from '../lib/desktop'
import type { Track } from '../lib/types'
import { THEMES } from '../themes'
import { VISUALIZERS } from '../visualizers'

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

const pickerRow = (on: boolean) =>
  clsx(
    'press flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-sm outline-none',
    'hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white/60',
    on ? 'text-white' : 'text-white/70',
  )

function PickerList<T extends string | null>({
  label,
  items,
  value,
  onPick,
}: {
  label: string
  items: { id: T; name: string }[]
  value: T
  onPick: (id: T) => void
}) {
  return (
    <div role="group" aria-label={label}>
      <div className="px-2 pt-2 pb-1 text-xs font-medium tracking-wide text-white/50 uppercase">{label}</div>
      {items.map((it) => (
        <button key={it.id ?? 'none'} type="button" aria-pressed={it.id === value} className={pickerRow(it.id === value)} onClick={() => onPick(it.id)}>
          <span className="min-w-0 flex-1 truncate">{it.name}</span>
          {it.id === value && <Check className="size-[1em] shrink-0" aria-hidden />}
        </button>
      ))}
    </div>
  )
}

/**
 * Style and visualizer, picked without leaving the miniplayer. Scrolls when the card is small.
 * The trigger is the style's name, like the style pill in the full window (the paint icon there means colours).
 */
function StylePicker({
  themeId,
  onTheme,
  visualizerId,
  onVisualizer,
  open,
  onOpenChange,
}: {
  themeId: string
  onTheme: (id: string) => void
  visualizerId: string | null
  onVisualizer: (id: string | null) => void
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const themeName = THEMES.find((th) => th.id === themeId)?.name ?? 'Style'
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={`Style: ${themeName}. Change style or visualizer`}
          className="press h-8 max-w-28 shrink-0 truncate rounded-lg px-2 text-xs font-medium text-white/80 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/60"
        >
          {themeName}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label="Style and visualizer"
          sideOffset={4}
          align="end"
          collisionPadding={8}
          // Stop the card's drag handler from grabbing clicks inside the list.
          onPointerDown={(e) => e.stopPropagation()}
          className="z-50 max-h-(--radix-popover-content-available-height) w-48 overflow-y-auto overscroll-contain rounded-2xl border border-white/10 bg-[rgb(28_28_28)] p-2 text-white outline-none"
        >
          <PickerList label="Style" items={THEMES} value={themeId} onPick={onTheme} />
          <PickerList
            label="Visualizer"
            items={[{ id: null, name: 'None' }, ...VISUALIZERS]}
            value={visualizerId}
            onPick={onVisualizer}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/**
 * The miniplayer: a small always-on-top card (the backend sizes and places the window) that plays
 * the same scene as the full window. The title and controls fade in on hover, on keyboard focus
 * and while paused, so the lyrics have the whole card the rest of the time.
 * Drag anywhere that isn't a button to move it; double-click or the expand button goes back.
 */
export function MiniPlayer({
  track,
  background,
  t,
  getPosition,
  themeId,
  onTheme,
  visualizerId,
  onVisualizer,
  lyricVersions,
  onNextVersion,
  children,
}: {
  track: Track
  /** The scene's background colour, painted under it so the rounded card never shows through. */
  background: string
  t: Transport
  getPosition: () => number
  themeId: string
  onTheme: (id: string) => void
  visualizerId: string | null
  onVisualizer: (id: string | null) => void
  /** Timed LRCLIB uploads of this song, when there's more than one, and which is shown. */
  lyricVersions?: { index: number; count: number } | null
  onNextVersion?: () => void
  /** The scene: style, visualizer and glow. */
  children: ReactNode
}) {
  const [pos, setPos] = useState(getPosition)
  useEffect(() => {
    const id = setInterval(() => setPos(getPosition()), 250)
    return () => clearInterval(id)
  }, [getPosition])
  const progress = Math.min(1, Math.max(0, pos / Math.max(1, t.durationMs)))
  const [picking, setPicking] = useState(false)
  const expand = () => desktop.setMini(false).catch(console.error)

  const startDrag = (e: PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return
    // The drag swallows the mouse-up, so no dblclick event arrives: treat a second press as one.
    if (e.detail === 2) return expand()
    if (e.detail > 2) return
    void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => getCurrentWindow().startDragging()).catch(() => {})
  }

  // Shown on hover or focus, and always while paused.
  const chrome = clsx(
    'absolute inset-x-0 z-30 flex items-center gap-2 px-4 transition-opacity duration-200 ease-out',
    'group-hover:opacity-100 group-focus-within:opacity-100',
    // The picker opens in a portal, outside the card's hover: keep the controls up while it's open.
    t.playing && !picking ? 'opacity-0' : 'opacity-100',
  )

  return (
    <Tooltip.Provider delayDuration={400}>
      <section
        aria-label="Miniplayer"
        onPointerDown={startDrag}
        // contain: paint clips the scene's full-window layers (glow, visualizer) to the rounded card.
        className="group fixed inset-0 cursor-default overflow-hidden rounded-3xl border border-white/10 text-white [contain:paint]"
        // Card radius 24 minus its 1px border: the glow's corners line up with the card's.
        style={{ background, '--frame-radius': '23px' } as React.CSSProperties}
      >
        {/* No top bar here: styles that leave room for one (via --top-bar) can use the whole card. */}
        <div className="absolute inset-0 [--top-bar:0px]">{children}</div>

        {/* Solid gradients, not blur: enough contrast for the controls over any style. */}
        <div className={clsx(chrome, 'top-0 bg-linear-to-b from-black/70 to-transparent pt-4 pb-8')}>
          <div className="size-8 shrink-0 overflow-hidden rounded-sm bg-white/10">
            {track.artUrl && <img src={track.artUrl} alt="" draggable={false} className="size-full object-cover" />}
          </div>
          <div className="min-w-0 flex-1 truncate text-xs leading-4 text-white/70">
            <span className="font-medium text-white">{track.title}</span>
            {track.artist ? ` · ${track.artist}` : ''}
          </div>
          <StylePicker
            themeId={themeId}
            onTheme={onTheme}
            visualizerId={visualizerId}
            onVisualizer={onVisualizer}
            open={picking}
            onOpenChange={setPicking}
          />
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <button
                type="button"
                aria-label="Back to the full window"
                onClick={expand}
                className="press grid size-8 shrink-0 place-items-center rounded-lg text-sm text-white/80 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/60"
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

        <div className={clsx(chrome, 'bottom-0 gap-1 bg-linear-to-t from-black/70 to-transparent pt-8 pr-8 pb-4')}>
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
          {lyricVersions && onNextVersion && (
            <MiniButton
              label={`Lyrics out of sync? Try another version (V) · ${
                lyricVersions.index === 0 ? 'best match' : `${lyricVersions.index + 1} of ${lyricVersions.count}`
              }`}
              reason={null}
              onClick={onNextVersion}
            >
              <RefreshCw className="size-[1em]" aria-hidden />
            </MiniButton>
          )}
          <div
            className="ml-2 h-1 flex-1 overflow-hidden rounded-sm bg-white/20"
            role="progressbar"
            aria-label="Song position"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
          >
            <div className="h-full origin-left bg-white/90" style={{ transform: `scaleX(${progress})` }} />
          </div>
        </div>
        {/* Resize grip: any edge resizes too, but the corner is the obvious place to grab. */}
        <div
          aria-hidden
          onPointerDown={(e) => {
            if (e.button !== 0) return
            e.stopPropagation()
            void import('@tauri-apps/api/window')
              .then(({ getCurrentWindow }) => getCurrentWindow().startResizeDragging('SouthEast'))
              .catch(() => {})
          }}
          className={clsx(
            'absolute right-0 bottom-0 z-40 size-6 cursor-se-resize transition-opacity duration-200',
            'group-hover:opacity-100',
            t.playing ? 'opacity-0' : 'opacity-100',
          )}
        >
          <svg viewBox="0 0 24 24" className="size-full text-white/60" aria-hidden>
            <path d="M18 10 L10 18 M18 14 L14 18" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </div>
      </section>
    </Tooltip.Provider>
  )
}
