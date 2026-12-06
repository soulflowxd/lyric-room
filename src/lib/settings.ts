import { useCallback, useEffect, useState } from 'react'

export type GlowMode = 'off' | 'song' | 'rainbow'

export type CustomColors = { text: string; highlight: string; secondary: string }

export type Settings = {
  themeId: string
  /** null = use the theme's own font. */
  font: string | null
  scale: number
  /** null = theme colours. */
  colors: CustomColors | null
  matchArt: boolean
  /** Per-track timing offset in ms (positive = lyrics later). Keyed by "title\x1fartist". */
  offsets: Record<string, number>
  forceDemo: boolean
  /** Audio-reactive background id, or null for none. */
  visualizer: string | null
  /** Light around the window edges that pulses with the music. */
  glow: GlowMode
  /** Flash the album cover when a new song starts, before the lyrics take over. */
  artIntro: boolean
  /** Client ID of the user's own Spotify developer app (not a secret). Tokens never live here. */
  spotifyClientId: string
}

const KEY = 'lyricroom.settings.v1'

export const defaults: Settings = {
  themeId: 'classic',
  font: null,
  scale: 1,
  colors: null,
  matchArt: true,
  offsets: {},
  forceDemo: false,
  visualizer: null,
  glow: 'song',
  artIntro: true,
  spotifyClientId: '',
}

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as Partial<Settings>
    // Older versions stored glow as a boolean.
    const glow = (parsed.glow as unknown) === true ? 'song' : (parsed.glow as unknown) === false ? 'off' : parsed.glow
    const spotifyClientId = typeof parsed.spotifyClientId === 'string' ? parsed.spotifyClientId.slice(0, 64) : ''
    return { ...defaults, ...parsed, glow: glow ?? defaults.glow, offsets: { ...(parsed.offsets ?? {}) }, spotifyClientId }
  } catch {
    return defaults
  }
}

export function useSettings() {
  const [settings, setSettings] = useState<Settings>(load)
  useEffect(() => {
    // Keep the offsets map from growing forever: remember the most recent 300 tracks.
    const entries = Object.entries(settings.offsets)
    const trimmed = entries.length > 300 ? { ...settings, offsets: Object.fromEntries(entries.slice(-300)) } : settings
    localStorage.setItem(KEY, JSON.stringify(trimmed))
  }, [settings])
  const update = useCallback((patch: Partial<Settings> | ((s: Settings) => Partial<Settings>)) => {
    setSettings((s) => ({ ...s, ...(typeof patch === 'function' ? patch(s) : patch) }))
  }, [])
  return [settings, update] as const
}

export const FONTS: { label: string; value: string | null }[] = [
  { label: 'Theme default', value: null },
  { label: 'Inter', value: "'Inter Variable', system-ui, sans-serif" },
  { label: 'Archivo Black', value: "'Archivo Black', system-ui, sans-serif" },
  { label: 'Space Grotesk', value: "'Space Grotesk Variable', system-ui, sans-serif" },
  { label: 'Bricolage', value: "'Bricolage Grotesque Variable', system-ui, sans-serif" },
  { label: 'Fraunces', value: "'Fraunces', Georgia, serif" },
  { label: 'JetBrains Mono', value: "'JetBrains Mono Variable', ui-monospace, monospace" },
]
