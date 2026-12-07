import { useCallback, useEffect, useState } from 'react'
import { isSecondScreen } from './screen'
import { clampAnimSpeed, clampVizSpeed, setSpeeds } from './speed'

/** The app's own sans-serif: Allo with sharp corners (bundled in src/assets/fonts/allo-sharp, see main.tsx). */
const ALLO = "'Allo Sharp', system-ui, sans-serif"
/** What a saved "Allo" choice looked like before Allo Sharp replaced it. */
const OLD_ALLO = "'Allo', system-ui, sans-serif"

export type GlowMode = 'off' | 'song' | 'rainbow' | 'flow'
const GLOW_MODES: readonly GlowMode[] = ['off', 'song', 'rainbow', 'flow']

/** Messages style: 'lively' types each bubble in word by word, 'calm' is the quieter original. */
export type MessagesMotion = 'lively' | 'calm'

export type CustomColors = { text: string; highlight: string; secondary: string }

export type Settings = {
  themeId: string
  /**
   * CSS font-family. null = use the theme's own font. A single quoted family (e.g. `'Georgia'`) is a
   * user font (installed or a loaded file, see customFonts.ts) and falls back to the theme's font.
   */
  font: string | null
  scale: number
  /** null = theme colours. */
  colors: CustomColors | null
  matchArt: boolean
  /** Per-track timing offset in ms (positive = lyrics later). Keyed by "title\x1fartist". */
  offsets: Record<string, number>
  /**
   * "Phone sync": extra offset in ms (positive = lyrics later) for Spotify on another device
   * only, for that device's constant output latency. Applies to every song.
   */
  remoteSyncMs: number
  forceDemo: boolean
  /** Audio-reactive background id, or null for none. */
  visualizer: string | null
  /** Light around the window edges that pulses with the music. */
  glow: GlowMode
  /** Flash the album cover when a new song starts, before the lyrics take over. */
  artIntro: boolean
  /** How much the Messages style moves. */
  messagesMotion: MessagesMotion
  /** Show lyrics in other scripts (Japanese, Korean, Hindi…) in English letters. On by default.
   * (0.5.1 saved this as `romanize`, off; the new name turns it on for everyone once.) */
  englishLetters: boolean
  /** How fast the lyric styles animate (1 = as designed, lower = calmer). */
  animSpeed: number
  /** How fast the visualizers move (1 = as designed, lower = less distracting). */
  vizSpeed: number
  /** Look for a new version on GitHub at launch and every few hours (see PRIVACY.md). */
  checkUpdates: boolean
  /** Client ID of the user's own Spotify developer app (not a secret). Tokens never live here. */
  spotifyClientId: string
}

const MAIN_KEY = 'lyricroom.settings.v1'
/** The second screen has its own look (theme, font, colours...), seeded from the main window on first open. */
const SCREEN2_KEY = 'lyricroom.settings.screen2.v1'

/** Same in every window. They always live under MAIN_KEY, and windows pick up each other's changes. */
const SHARED = ['spotifyClientId', 'forceDemo', 'offsets', 'remoteSyncMs', 'checkUpdates'] as const
type Shared = Pick<Settings, (typeof SHARED)[number]>
const sharedOf = (s: Settings): Shared => ({
  spotifyClientId: s.spotifyClientId,
  forceDemo: s.forceDemo,
  offsets: s.offsets,
  remoteSyncMs: s.remoteSyncMs,
  checkUpdates: s.checkUpdates,
})

export const REMOTE_SYNC_LIMIT_MS = 2000
export const REMOTE_SYNC_STEP_MS = 50
/** Rounds to the 50 ms step and keeps within ±2 s. */
export const clampRemoteSync = (ms: unknown): number => {
  const n = typeof ms === 'number' && Number.isFinite(ms) ? ms : 0
  const stepped = Math.round(n / REMOTE_SYNC_STEP_MS) * REMOTE_SYNC_STEP_MS
  return Math.max(-REMOTE_SYNC_LIMIT_MS, Math.min(REMOTE_SYNC_LIMIT_MS, stepped)) || 0
}

/** Latest phone sync value, read every frame by the player clock without re-rendering it. */
let currentRemoteSyncMs = 0
export const getRemoteSyncMs = () => currentRemoteSyncMs
const sameShared = (a: Shared, b: Shared) => JSON.stringify(a) === JSON.stringify(b)

export const defaults: Settings = {
  themeId: 'classic',
  font: null,
  scale: 1,
  colors: null,
  matchArt: true,
  offsets: {},
  remoteSyncMs: 0,
  forceDemo: false,
  visualizer: null,
  glow: 'flow',
  artIntro: true,
  messagesMotion: 'lively',
  englishLetters: true,
  animSpeed: 1,
  vizSpeed: 1,
  checkUpdates: true,
  spotifyClientId: '',
}

function parse(raw: string | null): Settings {
  try {
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as Partial<Settings>
    // Older versions stored glow as a boolean.
    const glow = (parsed.glow as unknown) === true ? 'song' : (parsed.glow as unknown) === false ? 'off' : parsed.glow
    const spotifyClientId = typeof parsed.spotifyClientId === 'string' ? parsed.spotifyClientId.slice(0, 64) : ''
    return {
      ...defaults,
      ...parsed,
      glow: GLOW_MODES.includes(glow as GlowMode) ? (glow as GlowMode) : defaults.glow,
      offsets: { ...(parsed.offsets ?? {}) },
      spotifyClientId,
      // Inter, then Allo, were the built-in sans before Allo Sharp: a saved choice of either becomes Allo Sharp.
      font:
        typeof parsed.font === 'string' && parsed.font.length <= 300
          ? parsed.font.includes('Inter Variable') || parsed.font === OLD_ALLO
            ? ALLO
            : parsed.font
          : null,
      remoteSyncMs: clampRemoteSync(parsed.remoteSyncMs),
      messagesMotion: parsed.messagesMotion === 'calm' ? 'calm' : defaults.messagesMotion,
      englishLetters: parsed.englishLetters !== false,
      animSpeed: clampAnimSpeed(parsed.animSpeed),
      vizSpeed: clampVizSpeed(parsed.vizSpeed),
      checkUpdates: parsed.checkUpdates !== false,
    }
  } catch {
    return defaults
  }
}

function load(): Settings {
  const s = loadSaved()
  // Before anything renders, so styles start their animations at the saved speed.
  setSpeeds(s.animSpeed, s.vizSpeed)
  return s
}

function loadSaved(): Settings {
  const main = parse(localStorage.getItem(MAIN_KEY))
  if (!isSecondScreen) return main
  // First open of the second screen: start from the main window's look.
  const own = localStorage.getItem(SCREEN2_KEY)
  return { ...(own ? parse(own) : main), ...sharedOf(main) }
}

const trimOffsets = (offsets: Settings['offsets']) => {
  // Keep the offsets map from growing forever: remember the most recent 300 tracks.
  const entries = Object.entries(offsets)
  return entries.length > 300 ? Object.fromEntries(entries.slice(-300)) : offsets
}

export function useSettings() {
  const [settings, setSettings] = useState<Settings>(load)
  useEffect(() => {
    currentRemoteSyncMs = clampRemoteSync(settings.remoteSyncMs)
    const trimmed = { ...settings, offsets: trimOffsets(settings.offsets) }
    if (!isSecondScreen) {
      localStorage.setItem(MAIN_KEY, JSON.stringify(trimmed))
      return
    }
    localStorage.setItem(SCREEN2_KEY, JSON.stringify(trimmed))
    // Shared values changed here (e.g. "Back to Spotify", a timing nudge): write them through to the main key.
    const main = parse(localStorage.getItem(MAIN_KEY))
    if (!sameShared(sharedOf(main), sharedOf(trimmed))) {
      localStorage.setItem(MAIN_KEY, JSON.stringify({ ...main, ...sharedOf(trimmed) }))
    }
  }, [settings])
  // Another window changed the shared values. Only the shared fields are taken, so each window keeps its own look.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== MAIN_KEY || e.newValue === null) return
      const next = sharedOf(parse(e.newValue))
      setSettings((s) => (sameShared(sharedOf(s), next) ? s : { ...s, ...next }))
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])
  const update = useCallback((patch: Partial<Settings> | ((s: Settings) => Partial<Settings>)) => {
    setSettings((s) => ({ ...s, ...(typeof patch === 'function' ? patch(s) : patch) }))
  }, [])
  return [settings, update] as const
}

export const FONTS: { label: string; value: string | null }[] = [
  { label: 'Theme default', value: null },
  { label: 'Allo Sharp', value: ALLO },
  { label: 'Archivo Black', value: "'Archivo Black', system-ui, sans-serif" },
  { label: 'Space Grotesk', value: "'Space Grotesk Variable', system-ui, sans-serif" },
  { label: 'Bricolage', value: "'Bricolage Grotesque Variable', system-ui, sans-serif" },
  { label: 'Fraunces', value: "'Fraunces', Georgia, serif" },
  { label: 'JetBrains Mono', value: "'JetBrains Mono Variable', ui-monospace, monospace" },
]
