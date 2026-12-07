import * as Popover from '@radix-ui/react-popover'
import * as Slider from '@radix-ui/react-slider'
import * as Tooltip from '@radix-ui/react-tooltip'
import { clsx } from 'clsx'
import { Pause, Play, RefreshCw, SkipBack, SkipForward, Volume, Volume1, Volume2, VolumeX } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { RECONNECT_TEXT, type Transport } from '../lib/control'

const TOOLTIP_CLASS =
  'z-50 max-w-64 rounded-lg border border-white/10 bg-[rgb(18_18_22)] shadow-lg px-2 py-1 text-xs text-white'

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
            big ? 'size-10 text-lg' : 'size-8 text-sm',
            disabled ? 'cursor-not-allowed text-white/30' : 'press text-white/80 hover:bg-white/10 hover:text-white',
          )}
        >
          {children}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content sideOffset={8} className={TOOLTIP_CLASS}>
          {disabled ? `${label} · ${reason}` : label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

/** Local volume changes go out at most this often while dragging (leading + trailing). */
const VOLUME_THROTTLE_MS = 150
/** Spotify elsewhere goes through the rate-limited Web API: only settled values, after a pause. */
const VOLUME_REMOTE_DEBOUNCE_MS = 300
const WHEEL_STEP = 5
/** How often the level is re-read while the bar is visible (Spotify's own slider may move it). */
const VOLUME_REFRESH_MS = { local: 5_000, remote: 30_000 } as const

function VolumeIcon({ percent }: { percent: number | null }) {
  const Icon = percent === null ? Volume2 : percent === 0 ? VolumeX : percent < 34 ? Volume : percent < 67 ? Volume1 : Volume2
  return <Icon className="size-[1em]" aria-hidden />
}

/**
 * Spotify's own volume (never the system's): a speaker button that opens a slider. Scrolling
 * over the button (or the panel) nudges it by 5; the speaker in the panel mutes and restores.
 * Sends are throttled (debounced for the Web API), and the chosen level stays on screen until
 * the source has answered, so the thumb doesn't jump back mid-change.
 */
function VolumeControl({ t, visible }: { t: Transport; visible: boolean }) {
  const [open, setOpen] = useState(false)
  /** Level being dragged or sent, shown instead of the reported one until the source answers. */
  const [pick, setPick] = useState<{ source: string; value: number } | null>(null)
  const source = t.source
  const setTarget = useCallback((value: number | null) => setPick(value === null ? null : { source, value }), [source])
  const target = pick?.source === source ? pick.value : null
  const disabled = t.volumeReason !== null
  const known = t.volume !== null
  const shown = target ?? t.volume ?? 0
  const remote = source === 'remote'

  const q = useRef({ timer: 0, pending: null as number | null, lastSent: 0, seq: 0, lastAudible: 50 })
  const { setVolume, refreshVolume } = t

  const send = useCallback(
    (v: number) => {
      const s = q.current
      const seq = ++s.seq
      s.lastSent = Date.now()
      if (v > 0) s.lastAudible = v
      void setVolume(v).then(() => {
        // Only the newest request, with nothing queued behind it, hands back to the reported level.
        if (q.current.seq === seq && q.current.pending === null) setTarget(null)
      })
    },
    [setVolume, setTarget],
  )

  /** Shows `v` at once and sends it: throttled for this computer, debounced for the Web API. */
  const change = useCallback(
    (v: number) => {
      const s = q.current
      v = Math.round(Math.max(0, Math.min(100, v)))
      setTarget(v)
      s.pending = v
      const flush = () => {
        s.timer = 0
        const p = s.pending
        s.pending = null
        if (p !== null) send(p)
      }
      if (remote) {
        window.clearTimeout(s.timer)
        s.timer = window.setTimeout(flush, VOLUME_REMOTE_DEBOUNCE_MS)
        return
      }
      if (s.timer) return // A trailing send is already queued; it picks up the latest value.
      const wait = s.lastSent + VOLUME_THROTTLE_MS - Date.now()
      if (wait <= 0) flush()
      else s.timer = window.setTimeout(flush, wait)
    },
    [remote, send, setTarget],
  )

  // Drop a queued send when the source changes or the bar goes away.
  useEffect(() => {
    const s = q.current
    return () => {
      window.clearTimeout(s.timer)
      s.timer = 0
      s.pending = null
    }
  }, [t.source])

  // Re-read now and then while shown (and when the panel opens), unless a change is in flight.
  useEffect(() => {
    if (!visible || t.source === 'demo') return
    const id = window.setInterval(() => {
      if (q.current.pending === null) refreshVolume()
    }, VOLUME_REFRESH_MS[t.source])
    return () => window.clearInterval(id)
  }, [visible, t.source, refreshVolume])

  const toggleMute = () => {
    if (shown > 0) {
      q.current.lastAudible = shown
      change(0)
    } else change(q.current.lastAudible || 50)
  }

  // Wheel: a non-passive listener, so the page doesn't scroll instead.
  const wheel = useRef<(e: WheelEvent) => void>(() => {})
  useEffect(() => {
    wheel.current = (e: WheelEvent) => {
      if (disabled || !known || e.deltaY === 0) return
      e.preventDefault()
      change(shown + (e.deltaY < 0 ? WHEEL_STEP : -WHEEL_STEP))
    }
  })
  const wheelRef = useCallback((el: HTMLElement | null) => {
    if (!el) return
    const h = (e: WheelEvent) => wheel.current(e)
    el.addEventListener('wheel', h, { passive: false })
    return () => el.removeEventListener('wheel', h)
  }, [])

  const thumb = useRef<HTMLSpanElement>(null)
  const label = 'Spotify volume'
  const tip = disabled ? `${label} · ${t.volumeReason}` : known ? `${label} · ${shown}%` : label

  return (
    <Popover.Root
      open={open && !disabled}
      onOpenChange={(o) => {
        if (o && disabled) return
        setOpen(o)
        if (o) refreshVolume()
      }}
    >
      <Tooltip.Root>
        <Popover.Trigger asChild>
          <Tooltip.Trigger asChild>
            {/* aria-disabled instead of disabled, so the tooltip can still explain why. */}
            <button
              ref={wheelRef}
              type="button"
              aria-label={known ? `${label}, ${shown}%` : label}
              aria-disabled={disabled || undefined}
              // A disabled button re-checks on hover, e.g. once Spotify has started playing.
              onPointerEnter={disabled ? refreshVolume : undefined}
              className={clsx(
                'hidden size-8 shrink-0 place-items-center rounded-lg text-sm outline-none focus-visible:ring-2 focus-visible:ring-white/60 @2xs:grid',
                disabled
                  ? 'cursor-not-allowed text-white/30'
                  : 'press text-white/80 hover:bg-white/10 hover:text-white data-[state=open]:bg-white/15',
              )}
            >
              <VolumeIcon percent={known ? shown : null} />
            </button>
          </Tooltip.Trigger>
        </Popover.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content sideOffset={8} className={TOOLTIP_CLASS}>
            {tip}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
      <Popover.Portal>
        <Popover.Content
          ref={wheelRef}
          side="bottom"
          align="center"
          sideOffset={8}
          collisionPadding={16}
          // Keyboard users land on the slider: arrow keys change the volume straight away.
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            thumb.current?.focus()
          }}
          className="glass z-50 flex origin-(--radix-popover-content-transform-origin) items-center gap-2 rounded-xl p-2 text-white outline-none data-[state=open]:animate-[dialog-in_180ms_cubic-bezier(0.2,0.9,0.3,1.1)] motion-reduce:animate-none"
        >
          {/* Panel radius 12 minus padding 8: the inner button is 4. */}
          <button
            type="button"
            onClick={toggleMute}
            disabled={!known}
            aria-label={shown === 0 ? 'Unmute Spotify' : 'Mute Spotify'}
            className="press grid size-8 shrink-0 place-items-center rounded-sm text-sm text-white/80 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/60 disabled:opacity-50"
          >
            <VolumeIcon percent={known ? shown : null} />
          </button>
          <Slider.Root
            className="relative flex h-8 w-32 touch-none items-center select-none"
            min={0}
            max={100}
            step={1}
            value={[shown]}
            disabled={!known}
            onValueChange={([v]) => {
              // Spotify elsewhere only hears the settled value (on release); this computer follows along.
              if (remote) setTarget(v)
              else change(v)
            }}
            onValueCommit={([v]) => change(v)}
            aria-label={label}
          >
            <Slider.Track className="relative h-1 grow rounded-full bg-white/20">
              <Slider.Range className="absolute h-full rounded-full bg-white" />
            </Slider.Track>
            <Slider.Thumb
              ref={thumb}
              aria-label={label}
              aria-valuetext={`${shown}%`}
              className="block size-3 rounded-full bg-white shadow outline-none focus-visible:ring-2 focus-visible:ring-white/60"
            />
          </Slider.Root>
          <span className="w-10 text-right text-xs text-white/70 tabular-nums" aria-hidden>
            {known ? `${shown}%` : '…'}
          </span>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** A committed seek is shown until the clock gets there (or this long), so the thumb doesn't snap back. */
const SETTLE_MS = 2000

/**
 * Compact previous / play-pause / next and a scrubbable progress bar, sized for the top bar.
 * Seeks once on release (or per key press), never continuously while dragging.
 *
 * Responsive via container queries: the nearest `@container` ancestor (the top bar's now-playing
 * area) decides what fits. The seek bar goes first, then the times, then the volume button; the
 * three playback buttons always stay.
 */
export function HeaderTransport({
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
    <Tooltip.Provider delayDuration={400}>
      {/* The gaps between controls still drag the window; the controls themselves don't. */}
      <div
        data-tauri-drag-region
        data-tour="playback"
        role="group"
        aria-label="Playback"
        className="relative flex shrink-0 items-center gap-1 text-white"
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

        {/* Times appear once there's room; the seek bar needs a bit more. */}
        <div data-tauri-drag-region className="hidden items-center gap-2 pl-2 @xs:flex">
          <span className="text-xs text-white/70 tabular-nums" aria-hidden>
            {clockText(shown)}
          </span>
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <Slider.Root
                className={clsx(
                  'relative hidden h-8 w-24 touch-none items-center select-none @min-[26rem]:flex @xl:w-40',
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
                  className="block size-3 rounded-full bg-white shadow outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                />
              </Slider.Root>
            </Tooltip.Trigger>
            {seekText && (
              <Tooltip.Portal>
                <Tooltip.Content sideOffset={8} className={TOOLTIP_CLASS}>
                  {seekText}
                </Tooltip.Content>
              </Tooltip.Portal>
            )}
          </Tooltip.Root>
          <span className="text-xs text-white/70 tabular-nums" aria-hidden>
            −{clockText(duration - shown)}
          </span>
        </div>

        <VolumeControl t={t} visible={visible} />

        {t.needsReconnect && onReconnect && (
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <button
                type="button"
                onClick={onReconnect}
                aria-label={RECONNECT_TEXT}
                className="press ml-1 flex h-8 shrink-0 items-center gap-1 rounded-lg bg-white px-2 text-xs font-medium text-black outline-none hover:bg-white/90 focus-visible:ring-2 focus-visible:ring-white/60"
              >
                <RefreshCw className="size-[1em]" aria-hidden />
                <span className="hidden @md:inline">Reconnect</span>
              </button>
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Content sideOffset={8} className={TOOLTIP_CLASS}>
                {RECONNECT_TEXT}
              </Tooltip.Content>
            </Tooltip.Portal>
          </Tooltip.Root>
        )}

        {t.error && (
          <p
            role="status"
            className="pointer-events-none absolute border border-white/10 bg-[rgb(18_18_22)] shadow-lg top-full right-0 mt-2 w-max max-w-64 rounded-lg px-2 py-1 text-xs text-white"
          >
            {t.error}
          </p>
        )}
      </div>
    </Tooltip.Provider>
  )
}
