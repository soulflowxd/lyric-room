import * as Dialog from '@radix-ui/react-dialog'
import * as Popover from '@radix-ui/react-popover'
import * as Slider from '@radix-ui/react-slider'
import { ANIM_SPEED, VIZ_SPEED, speedLabel } from '../lib/speed'
import * as Switch from '@radix-ui/react-switch'
import * as Tooltip from '@radix-ui/react-tooltip'
import { clsx } from 'clsx'
import { AnimatePresence, motion } from 'motion/react'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Clock,
  Layers,
  ListMusic,
  Copy,
  Maximize2,
  Minus,
  MonitorUp,
  Palette as PaletteIcon,
  PictureInPicture2,
  Plus,
  Smartphone,
  Type,
  X,
} from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { FontPicker } from './FontPicker'
import { QueuePanel } from './QueuePanel'
import { RECONNECT_TEXT } from '../lib/control'
import { credentialStoreName, desktop, miniShortcut, overlayShortcut } from '../lib/desktop'
import { showTour } from '../lib/onboarding'
import { openPrivacyNotice } from '../lib/update'
import { monitorLabel, secondScreen, useSecondScreen } from '../lib/screen'
import { useActiveSource } from '../lib/player'
import {
  clampRemoteSync,
  REMOTE_SYNC_LIMIT_MS,
  REMOTE_SYNC_STEP_MS,
  type CustomColors,
  type Settings,
} from '../lib/settings'
import { isValidClientId, SPOTIFY_REDIRECT_URI, type SpotifyRemote } from '../lib/spotify'
import type { Palette } from '../lib/types'
import { IslandPanel } from './StyleIsland'

/** Spring for the pill ⇄ library morph: quick, with a touch of overshoot like the iPhone island. */
const ISLAND_SPRING = { type: 'spring', stiffness: 380, damping: 32, mass: 0.9 } as const

function IconButton({
  label,
  onClick,
  children,
  danger,
  tour,
  wideOnly,
}: {
  label: string
  onClick?: () => void
  children: ReactNode
  danger?: boolean
  tour?: string
  /** Hide on narrow windows (under 768px) so the header never overflows. */
  wideOnly?: boolean
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          aria-label={label}
          data-tour={tour}
          onClick={onClick}
          className={clsx(
            'press size-8 place-items-center rounded-lg text-white/80 outline-none',
            wideOnly ? 'hidden md:grid' : 'grid',
            'hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/60',
            danger && 'hover:bg-red-500/80',
          )}
        >
          {children}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content sideOffset={8} className="glass rounded-lg px-2 py-1 text-xs text-white">
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

function Panel({
  label,
  icon,
  children,
  wide,
  width = 'w-72',
  open,
  onOpenChange,
  tour,
}: {
  label: string
  icon: ReactNode
  children: ReactNode
  wide?: boolean
  /** Tailwind width class for normal (non-wide) panels. */
  width?: string
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** `data-tour` target for the onboarding walkthrough. */
  tour?: string
}) {
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Tooltip.Root>
        <Popover.Trigger asChild>
          <Tooltip.Trigger asChild>
            <button
              type="button"
              aria-label={label}
              data-tour={tour}
              className="press grid size-8 place-items-center rounded-lg text-white/80 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/60 data-[state=open]:bg-white/15"
            >
              {icon}
            </button>
          </Tooltip.Trigger>
        </Popover.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content sideOffset={8} className="glass rounded-lg px-2 py-1 text-xs text-white">
            {label}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
      <Popover.Portal>
        <Popover.Content
          sideOffset={8}
          align="end"
          collisionPadding={16}
          className={clsx(
            'glass z-50 rounded-2xl text-white outline-none transition-opacity duration-200',
            wide ? 'w-[min(960px,calc(100vw-32px))]' : `${width} p-4`,
          )}
        >
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/**
 * A speed multiplier with a reset to 1×. The value follows the drag locally and is saved once
 * the drag ends, so settings aren't rewritten (and every animation re-timed) on each tick.
 */
function SpeedSlider({
  label,
  hint,
  range,
  value,
  onChange,
}: {
  label: string
  hint: string
  range: { min: number; max: number; step: number }
  value: number
  onChange: (v: number) => void
}) {
  const [drag, setDrag] = useState<number | null>(null)
  const shown = drag ?? value
  return (
    <div className="pb-2">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span>
          {label} · <span className="tabular-nums">{speedLabel(shown)}</span>
        </span>
        {/* Always there (disabled at 1×), so focus never falls off the panel after a reset. */}
        <button
          className="press rounded-lg px-2 py-1 text-xs text-white/70 hover:bg-white/10 disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
          aria-label={`Reset ${label.toLowerCase()}`}
          disabled={shown === 1}
          onClick={() => {
            setDrag(null)
            onChange(1)
          }}
        >
          Reset
        </button>
      </div>
      <Slider.Root
        className="relative flex h-6 touch-none items-center select-none"
        min={range.min}
        max={range.max}
        step={range.step}
        value={[shown]}
        onValueChange={([v]) => setDrag(v)}
        onValueCommit={([v]) => {
          setDrag(null)
          onChange(v)
        }}
      >
        <Slider.Track className="relative h-1 grow rounded-full bg-white/20">
          <Slider.Range className="absolute h-full rounded-full bg-white" />
        </Slider.Track>
        {/* Radix puts the slider role on the thumb, so it carries the name and spoken value. */}
        <Slider.Thumb
          aria-label={label}
          aria-valuetext={speedLabel(shown)}
          className="block size-4 rounded-full bg-white shadow outline-none focus-visible:ring-2 focus-visible:ring-white/60" />
      </Slider.Root>
      <div className="text-xs text-white/50">{hint}</div>
    </div>
  )
}

const Label = ({ children }: { children: ReactNode }) => (
  <div className="pb-2 text-xs font-medium tracking-wide text-white/50 uppercase">{children}</div>
)

function ColorRow({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex items-center justify-between gap-4 py-1 text-sm">
      {label}
      <input
        type="color"
        value={toHex(value)}
        onChange={(e) => onChange(e.target.value)}
        className="h-8 w-16 cursor-pointer rounded-lg border border-white/15 bg-transparent"
      />
    </label>
  )
}

/** <input type=color> only accepts #rrggbb. */
function toHex(color: string): string {
  if (/^#[0-9a-f]{6}$/i.test(color)) return color
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) return '#ffffff'
  ctx.fillStyle = color
  const v = ctx.fillStyle
  return /^#[0-9a-f]{6}$/i.test(v) ? v : '#ffffff'
}

type Props = {
  visible: boolean
  title: string
  subtitle: string
  status: { tone: 'live' | 'other' | 'demo'; text: string }
  themeName: string
  onPrevTheme: () => void
  onNextTheme: () => void
  settings: Settings
  update: (p: Partial<Settings> | ((s: Settings) => Partial<Settings>)) => void
  palette: Palette
  offset: number
  onOffset: (ms: number) => void
  /** Synced LRCLIB uploads of this song (only when there's more than one) and which is shown. */
  lyricVersions?: { index: number; count: number } | null
  onNextVersion?: () => void
  onBestVersion?: () => void
  gallery: ReactNode
  /** Playback controls, shown between the song title and the style pill. */
  transport?: ReactNode
  galleryOpen: boolean
  onGalleryOpen: (open: boolean) => void
  spotify: SpotifyRemote
  /** This bar belongs to the second-screen window: no Spotify sign-in, overlay or window controls. */
  secondScreen?: boolean
}

/** Copies text and briefly confirms. */
function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(t)
  }, [copied])
  return (
    <button
      type="button"
      aria-label={copied ? 'Copied' : label}
      onClick={() =>
        navigator.clipboard
          ?.writeText(text)
          .then(() => setCopied(true))
          .catch(() => setCopied(false))
      }
      className="press grid size-8 shrink-0 place-items-center rounded-lg text-white/70 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/60"
    >
      {copied ? <Check className="size-4 text-emerald-400" /> : <Copy className="size-4" />}
    </button>
  )
}

const formatSync = (ms: number) =>
  ms === 0 ? 'In sync' : `${ms > 0 ? '+' : '−'}${(Math.abs(ms) / 1000).toFixed(2)}s`

/**
 * Global offset for Spotify on another device (a phone's Bluetooth or speaker latency).
 * Separate from the per-song timing; shown only while following another device.
 */
function PhoneSync({ value, onChange }: { value: number; onChange: (ms: number) => void }) {
  const set = (ms: number) => onChange(clampRemoteSync(ms))
  const nudge = 'press grid size-8 shrink-0 place-items-center rounded-lg bg-white/10 outline-none hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white/60 disabled:opacity-40'
  return (
    <div className="mt-4 border-t border-white/10 pt-4">
      <Label>Phone sync · {formatSync(value)}</Label>
      <p className="pb-2 text-xs text-white/60">
        For every song playing on another device. Use it if lyrics are always early or late there.
      </p>
      <div className="flex items-center gap-2">
        <button
          type="button"
          className={nudge}
          aria-label="Phone sync: lyrics 50 ms earlier"
          disabled={value <= -REMOTE_SYNC_LIMIT_MS}
          onClick={() => set(value - REMOTE_SYNC_STEP_MS)}
        >
          <Minus className="size-4" />
        </button>
        <Slider.Root
          className="relative flex h-6 grow touch-none items-center select-none"
          min={-REMOTE_SYNC_LIMIT_MS}
          max={REMOTE_SYNC_LIMIT_MS}
          step={REMOTE_SYNC_STEP_MS}
          value={[value]}
          onValueChange={([v]) => set(v)}
          aria-label="Phone sync offset"
        >
          <Slider.Track className="relative h-1 grow rounded-full bg-white/20">
            <Slider.Range className="absolute h-full rounded-full bg-white" />
          </Slider.Track>
          <Slider.Thumb
            aria-valuetext={formatSync(value)}
            className="block size-4 rounded-full bg-white shadow outline-none focus-visible:ring-2 focus-visible:ring-white/60"
          />
        </Slider.Root>
        <button
          type="button"
          className={nudge}
          aria-label="Phone sync: lyrics 50 ms later"
          disabled={value >= REMOTE_SYNC_LIMIT_MS}
          onClick={() => set(value + REMOTE_SYNC_STEP_MS)}
        >
          <Plus className="size-4" />
        </button>
      </div>
      <button
        className="press mt-2 rounded-lg px-2 py-1 text-xs text-white/70 hover:bg-white/10 disabled:opacity-40"
        disabled={value === 0}
        onClick={() => set(0)}
      >
        Reset phone sync
      </button>
    </div>
  )
}

/** "Phone & other devices": sign in to the Spotify Web API to follow playback on another device. */
function DevicesPanel({
  spotify,
  clientId,
  onClientId,
}: {
  spotify: SpotifyRemote
  clientId: string
  onClientId: (v: string) => void
}) {
  const { status, available } = spotify
  const [touched, setTouched] = useState(false)
  const valid = isValidClientId(clientId)
  const showInvalid = touched && clientId.trim() !== '' && !valid
  const statusText = !available
    ? 'Available in the desktop app'
    : status.connecting
      ? 'Waiting for you to sign in in the browser…'
      : !status.connected
        ? 'Not connected'
        : status.device && spotify.now
          ? `Playing on ${status.device}`
          : `Connected${status.user ? ` as ${status.user}` : ''}`
  return (
    <>
      <Label>Phone & other devices</Label>
      <p className="pb-4 text-xs text-white/60">
        Show lyrics when Spotify plays on your phone or another device, using your own Spotify developer app.
      </p>
      <ol className="flex list-decimal flex-col gap-1 pb-4 pl-4 text-xs text-white/70">
        <li>
          Create an app at <span className="text-white">developer.spotify.com/dashboard</span> (Web API).
        </li>
        <li>Add the redirect URI below to the app.</li>
        <li>Paste the app's Client ID here and connect.</li>
      </ol>

      <div className="pb-1 text-xs text-white/50">Redirect URI</div>
      <div className="mb-4 flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 py-1 pr-1 pl-2">
        <code className="min-w-0 flex-1 font-mono text-xs break-all select-text">{SPOTIFY_REDIRECT_URI}</code>
        <CopyButton text={SPOTIFY_REDIRECT_URI} label="Copy redirect URI" />
      </div>

      <label htmlFor="spotify-client-id" className="block pb-1 text-xs text-white/50">
        Client ID
      </label>
      <input
        id="spotify-client-id"
        type="text"
        inputMode="text"
        autoComplete="off"
        spellCheck={false}
        maxLength={64}
        placeholder="32 letters and digits"
        value={clientId}
        disabled={status.connected || status.connecting}
        aria-invalid={showInvalid || undefined}
        aria-describedby={showInvalid ? 'spotify-client-id-error' : undefined}
        onChange={(e) => onClientId(e.target.value.trim())}
        onBlur={() => setTouched(true)}
        className={clsx(
          'w-full rounded-lg border bg-white/5 px-2 py-1 font-mono text-xs text-white outline-none select-text placeholder:text-white/30',
          'focus-visible:ring-2 focus-visible:ring-white/60 disabled:opacity-50',
          showInvalid ? 'border-red-400/60' : 'border-white/10',
        )}
      />
      {showInvalid && (
        <p id="spotify-client-id-error" className="pt-1 text-xs text-red-300">
          A Client ID is 32 letters and digits.
        </p>
      )}

      <div className="flex items-center gap-2 pt-4 text-sm" role="status" aria-live="polite">
        <span
          aria-hidden
          className={clsx(
            'size-2 shrink-0 rounded-full',
            status.connected ? 'bg-emerald-400' : status.connecting ? 'bg-amber-300' : 'bg-white/30',
          )}
        />
        <span className="min-w-0 truncate">{statusText}</span>
      </div>
      {status.error && <p className="pt-1 text-xs text-red-300">{status.error}</p>}
      {status.connected && !status.canControl && (
        <p className="pt-2 text-xs text-amber-200">{RECONNECT_TEXT}: your sign-in is from an older version.</p>
      )}
      {status.connected && status.needsPremium && (
        <p className="pt-2 text-xs text-amber-200">Controlling playback on other devices needs Spotify Premium.</p>
      )}

      <div className="flex gap-2 pt-4">
        {status.connected && !status.canControl && valid && (
          <button
            type="button"
            className="press rounded-lg bg-white px-4 py-2 text-sm font-medium text-black outline-none hover:bg-white/90 focus-visible:ring-2 focus-visible:ring-white/60"
            onClick={() => spotify.connect(clientId)}
          >
            Reconnect
          </button>
        )}
        {status.connected ? (
          <button
            type="button"
            className="press rounded-lg bg-white/10 px-4 py-2 text-sm outline-none hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white/60"
            onClick={() => spotify.disconnect()}
          >
            Disconnect
          </button>
        ) : status.connecting ? (
          <button
            type="button"
            className="press rounded-lg bg-white/10 px-4 py-2 text-sm outline-none hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white/60"
            onClick={() => spotify.cancel()}
          >
            Cancel
          </button>
        ) : (
          <button
            type="button"
            disabled={!available || !valid}
            className="press rounded-lg bg-white px-4 py-2 text-sm font-medium text-black outline-none hover:bg-white/90 focus-visible:ring-2 focus-visible:ring-white/60 disabled:opacity-40"
            onClick={() => spotify.connect(clientId)}
          >
            Connect
          </button>
        )}
      </div>
      <p className="pt-4 text-xs text-white/50">
        Sign-in is stored in {credentialStoreName}. Only Spotify's own servers are contacted.
      </p>
    </>
  )
}

const SCREEN_LABEL = 'Show on another screen'

/** "Show on another screen": opens (or moves, or closes) one extra lyrics window. */
function ScreenPanel() {
  const screens = useSecondScreen()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  if (!screens.available) {
    // Plain browser during development: there are no windows or monitors to manage.
    return (
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <button
            type="button"
            aria-label={`${SCREEN_LABEL} (desktop app only)`}
            aria-disabled
            data-tour="screen2"
            className="grid size-8 cursor-not-allowed place-items-center rounded-lg text-white/40 outline-none focus-visible:ring-2 focus-visible:ring-white/60"
          >
            <MonitorUp className="size-4" />
          </button>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content sideOffset={8} className="glass rounded-lg px-2 py-1 text-xs text-white">
            {SCREEN_LABEL} · Desktop app only
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    )
  }
  const info = screens.info
  const monitors = info?.monitors ?? []
  const isOpen = info?.open ?? false
  const act = async (action: () => Promise<void>) => {
    setBusy(true)
    await action()
    setBusy(false)
  }
  return (
    <Panel
      label={SCREEN_LABEL}
      tour="screen2"
      icon={<MonitorUp className="size-4" />}
      width="w-80"
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (o) void screens.refresh()
      }}
    >
      <Label>{isOpen ? 'Second screen · Move to…' : SCREEN_LABEL}</Label>
      {!info && !screens.error ? (
        <p className="text-sm text-white/60">Looking for screens…</p>
      ) : monitors.length > 1 ? (
        <>
          <p className="pb-4 text-xs text-white/60">
            {isOpen
              ? 'Pick a screen to move the lyrics to. It fills that screen.'
              : 'Open a second lyrics window that fills the screen you pick. It follows the same song and has its own style.'}
          </p>
          <ul className="flex flex-col gap-1" aria-label="Connected screens">
            {monitors.map((m, i) => {
              const here = isOpen && m.hasSecond && (info?.fullscreen ?? false)
              const tags = [m.hasMain && 'This window', m.primary && 'Main display'].filter(Boolean).join(' · ')
              return (
                <li key={m.name || i}>
                  <button
                    type="button"
                    disabled={busy || here}
                    aria-current={here || undefined}
                    onClick={() => act(() => screens.open(m.name))}
                    className={clsx(
                      'press flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left outline-none',
                      'hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white/60 disabled:hover:bg-transparent',
                      here && 'bg-white/10',
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">{monitorLabel(m, i)}</span>
                      <span className="block truncate text-xs text-white/50 tabular-nums">
                        {m.width} × {m.height}
                        {tags ? ` · ${tags}` : ''}
                      </span>
                    </span>
                    {here ? (
                      <Check className="size-4 shrink-0 text-emerald-400" aria-label="Showing here" />
                    ) : (
                      <span className="shrink-0 text-xs text-white/60">{isOpen ? 'Move' : 'Open'}</span>
                    )}
                  </button>
                </li>
              )
            })}
          </ul>
        </>
      ) : (
        <>
          <p className="pb-4 text-xs text-white/60">
            Only one screen is connected. You can open a second lyrics window and drag it to another screen later.
          </p>
          {!isOpen && (
            <button
              type="button"
              disabled={busy || !info}
              onClick={() => act(() => screens.open(null))}
              className="press rounded-lg bg-white px-4 py-2 text-sm font-medium text-black outline-none hover:bg-white/90 focus-visible:ring-2 focus-visible:ring-white/60 disabled:opacity-40"
            >
              Open second window
            </button>
          )}
        </>
      )}
      {isOpen && (
        <button
          type="button"
          disabled={busy}
          onClick={() => act(screens.close)}
          className="press mt-4 rounded-lg bg-white/10 px-4 py-2 text-sm outline-none hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white/60 disabled:opacity-40"
        >
          Close second screen
        </button>
      )}
      {screens.error && (
        <p className="pt-2 text-xs text-red-300" role="alert">
          {screens.error}
        </p>
      )}
    </Panel>
  )
}

export function TopBar(p: Props) {
  const colors: CustomColors = p.settings.colors ?? {
    text: p.palette.text,
    highlight: p.palette.highlight,
    secondary: p.palette.secondary,
  }
  const remoteActive = useActiveSource() === 'remote'
  const [queueOpen, setQueueOpen] = useState(false)
  return (
    <Tooltip.Provider delayDuration={400}>
      <header
        data-tauri-drag-region
        className={clsx(
          'fixed inset-x-0 top-0 z-40 flex h-14 items-center gap-2 px-2 transition-opacity duration-300',
          'bg-gradient-to-b from-black/50 to-transparent',
          p.visible ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
      >
        {/* Now playing + playback. A size container, so the controls drop parts by the room they
            actually get (seek bar first, then times); the title truncates before anything else.
            The min width keeps prev / play / next clear of the style pill. */}
        <div
          data-tauri-drag-region
          className={clsx(
            '@container flex flex-1 items-center gap-2 pl-2',
            // The second screen can be as narrow as 320px: there the controls only show from 768px up.
            !p.transport ? 'min-w-0' : p.secondScreen ? 'min-w-0 md:min-w-30' : 'min-w-30',
          )}
        >
          <div data-tauri-drag-region data-tour="song" className="min-w-0 flex-1 text-sm leading-tight">
            <div data-tauri-drag-region className="truncate font-medium text-white">
              {p.title}
            </div>
            <div data-tauri-drag-region className="truncate text-xs text-white/60">
              {p.subtitle}
            </div>
          </div>
          {p.transport && <div className={p.secondScreen ? 'hidden md:contents' : 'contents'}>{p.transport}</div>}
        </div>

        {/* Theme switcher. Opening the library morphs this pill into the pop-up (shared layoutId),
            like a Dynamic Island; while it's open an invisible copy holds the pill's place. */}
        {p.galleryOpen ? (
          <div aria-hidden className="invisible flex items-center gap-1 p-1">
            <div className="hidden size-8 md:block" />
            <div className="min-w-24 px-2 py-1 text-sm font-medium">{p.themeName}</div>
            <div className="hidden size-8 md:block" />
          </div>
        ) : (
          <motion.div
            layoutId="style-island"
            data-tour="styles"
            transition={ISLAND_SPRING}
            style={{ borderRadius: 12 }}
            className="flex items-center gap-1 p-1"
          >
            <IconButton label="Previous style (←)" onClick={p.onPrevTheme} wideOnly>
              <ChevronLeft className="size-4" />
            </IconButton>
            <button
              type="button"
              aria-label={`Style: ${p.themeName}. Open the style library`}
              aria-expanded={false}
              onClick={() => p.onGalleryOpen(true)}
              className="press min-w-24 rounded-lg px-2 py-1 text-center text-sm font-medium text-white outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white/60"
            >
              {p.themeName}
            </button>
            <IconButton label="Next style (→)" onClick={p.onNextTheme} wideOnly>
              <ChevronRight className="size-4" />
            </IconButton>
          </motion.div>
        )}

        <div className="flex flex-1 items-center justify-end gap-1">
          {/* Style library pop-up: grows out of the style pill; click anywhere outside or Esc closes it. */}
          <Dialog.Root open={p.galleryOpen} onOpenChange={p.onGalleryOpen}>
            <Dialog.Portal forceMount>
              <AnimatePresence>
                {p.galleryOpen && (
                  <Dialog.Overlay forceMount asChild key="overlay">
                    {/* Transparent click-catcher: no dimming, it's a pop-up, not a window. */}
                    <motion.div className="fixed inset-0 z-50" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
                  </Dialog.Overlay>
                )}
                {p.galleryOpen && (
                  <Dialog.Content forceMount asChild aria-describedby={undefined} key="island">
                    <IslandPanel
                      layoutId="style-island"
                      transition={ISLAND_SPRING}
                      style={{ borderRadius: 24 }}
                      className="fixed inset-x-0 top-2 z-50 mx-auto w-[min(1040px,calc(100vw-48px))] overflow-hidden border border-white/10 bg-[#141414] text-white shadow-[0_24px_80px_rgba(0,0,0,0.5)] outline-none"
                    >
                      <Dialog.Title className="sr-only">Style library</Dialog.Title>
                      {/* Content fades in once the island has mostly grown, so it never looks stretched. */}
                      <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1, transition: { delay: 0.12, duration: 0.2 } }}
                        exit={{ opacity: 0, transition: { duration: 0.08 } }}
                      >
                        <Dialog.Close
                          aria-label="Close"
                          className="press absolute top-4 right-4 z-10 grid size-8 place-items-center rounded-lg text-white/70 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/60"
                        >
                          <X className="size-4" />
                        </Dialog.Close>
                        {p.gallery}
                      </motion.div>
                    </IslandPanel>
                  </Dialog.Content>
                )}
              </AnimatePresence>
            </Dialog.Portal>
          </Dialog.Root>

          <Panel label="Font & size" tour="settings" icon={<Type className="size-4" />}>
            <FontPicker value={p.settings.font} onChange={(font) => p.update({ font })} />
            <Label>Size · {Math.round(p.settings.scale * 100)}%</Label>
            <Slider.Root
              className="relative flex h-6 touch-none items-center select-none"
              min={0.6}
              max={1.8}
              step={0.05}
              value={[p.settings.scale]}
              onValueChange={([v]) => p.update({ scale: v })}
              aria-label="Lyric size"
            >
              <Slider.Track className="relative h-1 grow rounded-full bg-white/20">
                <Slider.Range className="absolute h-full rounded-full bg-white" />
              </Slider.Track>
              <Slider.Thumb className="block size-4 rounded-full bg-white shadow outline-none focus-visible:ring-2 focus-visible:ring-white/60" />
            </Slider.Root>
            <button
              className="press mt-2 rounded-lg px-2 py-1 text-xs text-white/70 hover:bg-white/10"
              onClick={() => p.update({ scale: 1 })}
            >
              Reset size
            </button>
            <div className="mt-4 border-t border-white/10 pt-4">
              <label className="flex items-center justify-between gap-4 text-sm">
                English letters
                <Switch.Root
                  checked={p.settings.englishLetters}
                  onCheckedChange={(v) => p.update({ englishLetters: v })}
                  className="relative h-6 w-10 shrink-0 rounded-full bg-white/20 outline-none data-[state=checked]:bg-emerald-500 focus-visible:ring-2 focus-visible:ring-white/60"
                >
                  <Switch.Thumb className="block size-5 translate-x-0.5 rounded-full bg-white transition-transform data-[state=checked]:translate-x-[18px]" />
                </Switch.Root>
              </label>
              <p className="pt-1 text-xs text-white/60">
                Shows Japanese, Korean, Chinese, Hindi, Arabic, Russian and other lyrics in English letters, so you can sing along.
              </p>
            </div>
            {p.settings.themeId === 'messages' && (
              <div className="mt-4 border-t border-white/10 pt-4">
                <label className="flex items-center justify-between gap-4 text-sm">
                  Animated messages
                  <Switch.Root
                    checked={p.settings.messagesMotion === 'lively'}
                    onCheckedChange={(v) => p.update({ messagesMotion: v ? 'lively' : 'calm' })}
                    className="relative h-6 w-10 shrink-0 rounded-full bg-white/20 outline-none data-[state=checked]:bg-emerald-500 focus-visible:ring-2 focus-visible:ring-white/60"
                  >
                    <Switch.Thumb className="block size-5 translate-x-0.5 rounded-full bg-white transition-transform data-[state=checked]:translate-x-[18px]" />
                  </Switch.Root>
                </label>
                <p className="pt-1 text-xs text-white/60">Bubbles type themselves in as the words are sung. Off keeps the calmer thread.</p>
                {/* Same switch as Colours › "Use it in Messages", here where Messages' own options live. */}
                <label className="flex items-center justify-between gap-4 pt-4 text-sm">
                  Bubble colours from the album cover
                  <Switch.Root
                    checked={p.settings.matchArt && !p.settings.noArtStyles.includes('messages')}
                    onCheckedChange={(v) =>
                      p.update({
                        noArtStyles: v
                          ? p.settings.noArtStyles.filter((id) => id !== 'messages')
                          : [...p.settings.noArtStyles.filter((id) => id !== 'messages'), 'messages'],
                        // Turning it on when cover matching is off everywhere turns that on too.
                        ...(v && !p.settings.matchArt && { matchArt: true }),
                      })
                    }
                    className="relative h-6 w-10 shrink-0 rounded-full bg-white/20 outline-none data-[state=checked]:bg-emerald-500 focus-visible:ring-2 focus-visible:ring-white/60"
                  >
                    <Switch.Thumb className="block size-5 translate-x-0.5 rounded-full bg-white transition-transform data-[state=checked]:translate-x-[18px]" />
                  </Switch.Root>
                </label>
                <p className="pt-1 text-xs text-white/60">Off keeps the classic black thread with blue and grey bubbles.</p>
              </div>
            )}
            <div className="mt-4 border-t border-white/10 pt-4">
              <label className="flex items-center justify-between gap-4 text-sm">
                Check for updates
                <Switch.Root
                  checked={p.settings.checkUpdates}
                  onCheckedChange={(v) => p.update({ checkUpdates: v })}
                  className="relative h-6 w-10 shrink-0 rounded-full bg-white/20 outline-none data-[state=checked]:bg-emerald-500 focus-visible:ring-2 focus-visible:ring-white/60"
                >
                  <Switch.Thumb className="block size-5 translate-x-0.5 rounded-full bg-white transition-transform data-[state=checked]:translate-x-[18px]" />
                </Switch.Root>
              </label>
              <p className="pt-1 text-xs text-white/60">
                Looks on GitHub for a new version when the app opens and every few hours. GitHub sees your IP address.{' '}
                <button
                  type="button"
                  onClick={() => void openPrivacyNotice().catch(console.error)}
                  className="rounded-sm text-white/80 underline underline-offset-2 outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-white/60"
                >
                  Privacy notice
                </button>
              </p>
            </div>
          </Panel>

          <Panel label="Colours" tour="settings" icon={<PaletteIcon className="size-4" />}>
            <label className="flex items-center justify-between gap-4 pb-4 text-sm">
              Match the album cover
              <Switch.Root
                checked={p.settings.matchArt}
                onCheckedChange={(v) => p.update({ matchArt: v })}
                className="relative h-6 w-10 rounded-full bg-white/20 outline-none data-[state=checked]:bg-emerald-500 focus-visible:ring-2 focus-visible:ring-white/60"
              >
                <Switch.Thumb className="block size-5 translate-x-0.5 rounded-full bg-white transition-transform data-[state=checked]:translate-x-[18px]" />
              </Switch.Root>
            </label>
            {p.settings.matchArt && (
              <label className="flex items-center justify-between gap-4 pb-4 pl-4 text-sm text-white/80">
                <span className="min-w-0 truncate">Use it in {p.themeName}</span>
                <Switch.Root
                  checked={!p.settings.noArtStyles.includes(p.settings.themeId)}
                  onCheckedChange={(v) =>
                    p.update({
                      noArtStyles: v
                        ? p.settings.noArtStyles.filter((id) => id !== p.settings.themeId)
                        : [...p.settings.noArtStyles, p.settings.themeId],
                    })
                  }
                  className="relative h-6 w-10 shrink-0 rounded-full bg-white/20 outline-none data-[state=checked]:bg-emerald-500 focus-visible:ring-2 focus-visible:ring-white/60"
                >
                  <Switch.Thumb className="block size-5 translate-x-0.5 rounded-full bg-white transition-transform data-[state=checked]:translate-x-[18px]" />
                </Switch.Root>
              </label>
            )}
            <div className="pb-4">
              <label className="flex items-center justify-between gap-4 text-sm">
                Album cover as the background
                <Switch.Root
                  checked={p.settings.artBackground}
                  onCheckedChange={(v) => p.update({ artBackground: v })}
                  className="relative h-6 w-10 rounded-full bg-white/20 outline-none data-[state=checked]:bg-emerald-500 focus-visible:ring-2 focus-visible:ring-white/60"
                >
                  <Switch.Thumb className="block size-5 translate-x-0.5 rounded-full bg-white transition-transform data-[state=checked]:translate-x-[18px]" />
                </Switch.Root>
              </label>
              <p className="pt-1 text-xs text-white/60">
                Styles with their own scene, like Book, Messages or Cinema, keep theirs.
              </p>
            </div>
            <label className="flex items-center justify-between gap-4 pb-4 text-sm">
              Show the cover when a song starts
              <Switch.Root
                checked={p.settings.artIntro}
                onCheckedChange={(v) => p.update({ artIntro: v })}
                className="relative h-6 w-10 rounded-full bg-white/20 outline-none data-[state=checked]:bg-emerald-500 focus-visible:ring-2 focus-visible:ring-white/60"
              >
                <Switch.Thumb className="block size-5 translate-x-0.5 rounded-full bg-white transition-transform data-[state=checked]:translate-x-[18px]" />
              </Switch.Root>
            </label>
            <Label>Edge glow</Label>
            <div role="radiogroup" aria-label="Edge glow" className="mb-4 grid grid-cols-4 gap-1 rounded-xl bg-white/5 p-1">
              {(
                [
                  ['off', 'Off'],
                  ['song', 'Song'],
                  ['rainbow', 'Rainbow'],
                  ['flow', 'Flow'],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  role="radio"
                  aria-checked={p.settings.glow === v}
                  onClick={() => p.update({ glow: v })}
                  className={clsx(
                    'press rounded-lg px-2 py-1 text-xs outline-none focus-visible:ring-2 focus-visible:ring-white/60',
                    p.settings.glow === v ? 'bg-white text-black' : 'text-white/80 hover:bg-white/10',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <Label>Lyric colours</Label>
            <ColorRow label="Text" value={colors.text} onChange={(v) => p.update({ colors: { ...colors, text: v } })} />
            <ColorRow
              label="Highlight"
              value={colors.highlight}
              onChange={(v) => p.update({ colors: { ...colors, highlight: v } })}
            />
            <ColorRow
              label="Secondary"
              value={colors.secondary}
              onChange={(v) => p.update({ colors: { ...colors, secondary: v } })}
            />
            <button
              className="press mt-2 rounded-lg px-2 py-1 text-xs text-white/70 hover:bg-white/10 disabled:opacity-40"
              disabled={!p.settings.colors}
              onClick={() => p.update({ colors: null })}
            >
              Reset colours
            </button>
          </Panel>

          <Panel
            label="Queue"
            icon={<ListMusic className="size-4" />}
            width="w-96"
            open={queueOpen}
            onOpenChange={setQueueOpen}
          >
            <QueuePanel />
          </Panel>

          <Panel label="Lyric timing" tour="settings" icon={<Clock className="size-4" />}>
            <Label>Timing for this song</Label>
            <p className="pb-4 text-xs text-white/60">
              Nudge if lyrics run ahead or behind. Saved per song. Shortcuts: [ and ].
            </p>
            <div className="flex items-center justify-between gap-2">
              <button className="press rounded-lg bg-white/10 px-4 py-2 text-sm hover:bg-white/15" onClick={() => p.onOffset(p.offset - 100)}>
                Earlier
              </button>
              <span className="tabular-nums text-sm">
                {p.offset === 0 ? 'In sync' : `${p.offset > 0 ? '+' : '−'}${(Math.abs(p.offset) / 1000).toFixed(1)}s`}
              </span>
              <button className="press rounded-lg bg-white/10 px-4 py-2 text-sm hover:bg-white/15" onClick={() => p.onOffset(p.offset + 100)}>
                Later
              </button>
            </div>
            <button
              className="press mt-2 rounded-lg px-2 py-1 text-xs text-white/70 hover:bg-white/10 disabled:opacity-40"
              disabled={p.offset === 0}
              onClick={() => p.onOffset(0)}
            >
              Reset timing
            </button>
            {p.lyricVersions && (
              <div className="mt-4 border-t border-white/10 pt-4">
                <Label>Lyrics version</Label>
                <p className="pb-4 text-xs text-white/60">
                  Still off? This song has {p.lyricVersions.count} timed versions. Try another one (shortcut: V).
                  Your pick is saved for this song.
                </p>
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    className="press rounded-lg bg-white/10 px-4 py-2 text-sm hover:bg-white/15"
                    onClick={p.onNextVersion}
                  >
                    Try another version
                  </button>
                  <span aria-live="polite" className="tabular-nums text-sm">
                    {p.lyricVersions.index === 0
                      ? 'Best match'
                      : `${p.lyricVersions.index + 1} of ${p.lyricVersions.count}`}
                  </span>
                </div>
                <button
                  type="button"
                  className="press mt-2 rounded-lg px-2 py-1 text-xs text-white/70 hover:bg-white/10 disabled:opacity-40"
                  disabled={p.lyricVersions.index === 0}
                  onClick={p.onBestVersion}
                >
                  Back to best match
                </button>
              </div>
            )}
            {remoteActive && (
              <PhoneSync value={p.settings.remoteSyncMs} onChange={(ms) => p.update({ remoteSyncMs: ms })} />
            )}
            <div className="mt-4 border-t border-white/10 pt-4">
              <SpeedSlider
                label="Animation speed"
                hint="How fast words and lines move in every style."
                range={ANIM_SPEED}
                value={p.settings.animSpeed}
                onChange={(animSpeed) => p.update({ animSpeed })}
              />
              <SpeedSlider
                label="Visualizer speed"
                hint="Slow the visualizers down if they're too busy."
                range={VIZ_SPEED}
                value={p.settings.vizSpeed}
                onChange={(vizSpeed) => p.update({ vizSpeed })}
              />
            </div>
          </Panel>

          {p.secondScreen ? (
            <>
              <span className="mx-1 h-4 w-px bg-white/15" aria-hidden />
              <IconButton label="Close second screen (Esc)" onClick={() => secondScreen.close().catch(console.error)} danger>
                <X className="size-4" />
              </IconButton>
            </>
          ) : (
            <>
              <Panel label="Phone & other devices" tour="devices" icon={<Smartphone className="size-4" />} width="w-80">
                <DevicesPanel
                  spotify={p.spotify}
                  clientId={p.settings.spotifyClientId}
                  onClientId={(v) => p.update({ spotifyClientId: v })}
                />
              </Panel>

              <ScreenPanel />

              <IconButton label={`Miniplayer (${miniShortcut})`} tour="mini" onClick={() => desktop.setMini(true)}>
                <PictureInPicture2 className="size-4" />
              </IconButton>
              <IconButton label={`Overlay on desktop (${overlayShortcut})`} tour="overlay" onClick={() => desktop.setOverlay(true)}>
                <Layers className="size-4" />
              </IconButton>
              <IconButton label="Show the tour again" onClick={showTour}>
                <CircleHelp className="size-4" />
              </IconButton>
              <span className="mx-1 h-4 w-px bg-white/15" aria-hidden />
              <IconButton label="Minimize" onClick={() => desktop.minimize()}>
                <Minus className="size-4" />
              </IconButton>
              <IconButton label="Maximize" onClick={() => desktop.toggleMaximize()}>
                <Maximize2 className="size-4" />
              </IconButton>
              <IconButton label="Close to tray" onClick={() => desktop.hide()} danger>
                <X className="size-4" />
              </IconButton>
            </>
          )}
        </div>
      </header>
    </Tooltip.Provider>
  )
}
