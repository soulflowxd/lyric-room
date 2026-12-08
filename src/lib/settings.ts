import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
  /** Styles (by id) that keep their own colours even when matchArt is on. */
  noArtStyles: string[]
  /** Blurred album cover behind styles that don't draw their own background. */
  artBackground: boolean
  /** Per-track timing offset in ms (positive = lyrics later). Keyed by "title\x1fartist". */
  offsets: Record<string, number>
  /** Per-track LRCLIB upload chosen with "Try another version" (record id). Absent = best match. */
  lyricPicks: Record<string, number>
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
const SHARED = ['spotifyClientId', 'forceDemo', 'offsets', 'lyricPicks', 'remoteSyncMs', 'checkUpdates'] as const
type Shared = Pick<Settings, (typeof SHARED)[number]>
const sharedOf = (s: Settings): Shared => ({
  spotifyClientId: s.spotifyClientId,
  forceDemo: s.forceDemo,
  offsets: s.offsets,
  lyricPicks: s.lyricPicks,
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
  artBackground: false,
  noArtStyles: [],
  offsets: {},
  lyricPicks: {},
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
      lyricPicks: Object.fromEntries(
        Object.entries(parsed.lyricPicks ?? {}).filter(([, v]) => Number.isSafeInteger(v) && v > 0),
      ),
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
      artBackground: parsed.artBackground === true,
      noArtStyles: Array.isArray(parsed.noArtStyles)
        ? parsed.noArtStyles.filter((id): id is string => typeof id === 'string').slice(0, 100)
        : [],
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

const trimOffsets = <T,>(offsets: Record<string, T>) => {
  // Keep per-song maps from growing forever: remember the most recent 300 tracks.
  const entries = Object.entries(offsets)
  return entries.length > 300 ? Object.fromEntries(entries.slice(-300)) : offsets
}

// ---------------------------------------------------------------------------
// Undo / redo (Ctrl+Z, Ctrl+Y). Per window, for this session only.

/** Changes to the same settings this close together are one step (a slider drag, typing, held arrow keys). */
const COALESCE_MS = 600
const HISTORY_MAX = 100

/**
 * Not undoable: connection and app behaviour, not the look. Undoing them could quietly break the
 * Spotify connection or flip the app into the demo, which would read as a bug, not an undo.
 */
type NotUndoable = 'spotifyClientId' | 'forceDemo' | 'checkUpdates' | 'remoteSyncMs'
type Undoable = Exclude<keyof Settings, NotUndoable>

/** The undoable settings, and what each is called in the "Undid …" notice. */
const LABELS: Record<Undoable, string> = {
  themeId: 'style',
  font: 'font',
  scale: 'lyric size',
  colors: 'colours',
  matchArt: 'match the album cover',
  artBackground: 'album cover background',
  noArtStyles: 'cover colours for this style',
  offsets: 'lyric timing',
  lyricPicks: 'lyrics version',
  visualizer: 'visualizer',
  glow: 'edge glow',
  artIntro: 'cover when a song starts',
  messagesMotion: 'animated messages',
  englishLetters: 'English letters',
  animSpeed: 'animation speed',
  vizSpeed: 'visualizer speed',
}

const UNDOABLE = Object.keys(LABELS) as Undoable[]
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)
const changedKeys = (a: Settings, b: Settings) => UNDOABLE.filter((k) => !same(a[k], b[k]))
const pick = (s: Settings, keys: Undoable[]): Partial<Settings> => Object.fromEntries(keys.map((k) => [k, s[k]]))

/** "style", or "style and font", or "style, font and 2 more". */
function describe(keys: Undoable[]): string {
  const names = keys.map((k) => LABELS[k])
  if (names.length <= 1) return names[0] ?? 'settings'
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`
}

/**
 * One undo step: only the settings it changed, before and after. Undo puts back just those, so it
 * never rolls back anything else (say, a timing fix made in the other window since).
 */
type Step = { keys: Undoable[]; before: Partial<Settings>; after: Partial<Settings> }

export type SettingsHistory = {
  /** Steps back one change. Returns what it undid ("lyric size"), or null when there's nothing to undo. */
  undo: () => string | null
  redo: () => string | null
}

export function useSettings() {
  const [settings, setSettingsState] = useState<Settings>(load)
  // The latest settings, so updates made in a row each build on the one before, and history
  // is recorded outside React's state updaters (those may run twice in development).
  const current = useRef(settings)
  const past = useRef<Step[]>([])
  const future = useRef<Step[]>([])
  const lastChange = useRef({ at: 0, sig: '' })
  const setSettings = useCallback((next: Settings) => {
    current.current = next
    setSettingsState(next)
  }, [])

  useEffect(() => {
    currentRemoteSyncMs = clampRemoteSync(settings.remoteSyncMs)
    const trimmed = { ...settings, offsets: trimOffsets(settings.offsets), lyricPicks: trimOffsets(settings.lyricPicks) }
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
      const s = current.current
      // Another window's change isn't this window's to undo, so it's not recorded here.
      if (!sameShared(sharedOf(s), next)) setSettings({ ...s, ...next })
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [setSettings])

  const update = useCallback(
    (patch: Partial<Settings> | ((s: Settings) => Partial<Settings>)) => {
      const before = current.current
      const next = { ...before, ...(typeof patch === 'function' ? patch(before) : patch) }
      if ((Object.keys(next) as (keyof Settings)[]).every((k) => same(before[k], next[k]))) return
      const keys = changedKeys(before, next)
      if (keys.length > 0) {
        const now = performance.now()
        const sig = keys.join(',')
        const last = past.current[past.current.length - 1]
        // A continuing drag or burst of the same change extends the last step instead of adding one.
        if (last && sig === lastChange.current.sig && now - lastChange.current.at < COALESCE_MS) last.after = pick(next, keys)
        else {
          past.current.push({ keys, before: pick(before, keys), after: pick(next, keys) })
          if (past.current.length > HISTORY_MAX) past.current.shift()
        }
        lastChange.current = { at: now, sig }
        future.current = []
      }
      setSettings(next)
    },
    [setSettings],
  )

  const history = useMemo<SettingsHistory>(() => {
    const step = (from: { current: Step[] }, to: { current: Step[] }, side: 'before' | 'after') => {
      const s = from.current.pop()
      if (!s) return null
      to.current.push(s)
      // The next change starts a fresh step, even if it touches the same setting.
      lastChange.current = { at: 0, sig: '' }
      setSettings({ ...current.current, ...s[side] })
      return describe(s.keys)
    }
    return { undo: () => step(past, future, 'before'), redo: () => step(future, past, 'after') }
  }, [setSettings])

  return [settings, update, history] as const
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
