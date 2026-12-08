/** All times are in milliseconds from the start of the track. */
export type Word = { text: string; start: number; end: number }

export type Line = {
  text: string
  start: number
  /** When the line stops being "current" (next line's start, or start + a capped duration). */
  end: number
  words: Word[]
  /** True for instrumental gaps. Themes usually render these as a quiet breather (e.g. "• • •"). */
  gap?: boolean
}

export type Lyrics = {
  lines: Line[]
  /** false = plain lyrics with no timestamps (themes should show them statically / scrolling). */
  synced: boolean
  /** true when the source gave real per-word timings; false when word timings are estimated from line timings. */
  wordLevel: boolean
  source: 'lrclib' | 'demo'
}

export type Track = {
  id: string
  title: string
  artist: string
  album: string
  /** data: URL or null. */
  artUrl: string | null
  durationMs: number
}

export type Palette = {
  /** Full-bleed background. Is 'transparent' in overlay mode — paint backgrounds ONLY with this value. */
  bg: string
  /** Main lyric text. */
  text: string
  /** The word/line being sung right now. */
  highlight: string
  /** Past/upcoming lines, captions, hints. */
  secondary: string
  /** A second accent (album art or theme default). */
  accent: string
}

/**
 * Tones taken from the album cover. bg: very dark backdrop. vibrant: bright highlight.
 * accent: second colour. deep: mid-dark fill that white text can sit on. surface: dark,
 * low-saturation panel. ink: dark colour for marks printed on light paper.
 */
export type ArtTone = 'bg' | 'vibrant' | 'accent' | 'deep' | 'surface' | 'ink'

export type ThemeProps = {
  lyrics: Lyrics
  track: Track | null
  palette: Palette
  /** CSS font-family chosen for this theme (user override or the theme default). Always set. */
  font: string
  /** User size multiplier, 0.6–1.8. Multiply your base font sizes by it. */
  scale: number
  /** true when rendered as a small gallery thumbnail: skip heavy effects, keep it legible. */
  preview?: boolean
  /** true in desktop overlay mode (transparent, click-through window over other apps). */
  overlay?: boolean
  /** true in the miniplayer: a small card with no top bar to leave room for. */
  compact?: boolean
  /** How much motion the theme may use (only Messages reads it so far). Defaults to 'lively'. */
  motionLevel?: 'lively' | 'calm'
}

export type ThemeDef = {
  id: string
  name: string
  blurb: string
  /** Default palette when custom colours and album matching are off. */
  palette: Palette
  /**
   * The look depends on its own fixed colours, so "Match the album cover" only recolours the
   * palette keys listed in `artColors` (none if it is missing), each with a tone picked to suit.
   */
  keepColors?: boolean
  /** With keepColors: which palette keys follow the album cover, and in what tone. */
  artColors?: Partial<Record<keyof Palette, ArtTone>>
  /** Draws its own scene (paper, a phone, a board...), so the album cover background is not used. */
  ownBackground?: boolean
  /** Default CSS font-family. */
  font: string
  Component: React.ComponentType<ThemeProps>
}

export type VisualizerProps = {
  palette: Palette
  /** Small gallery thumbnail: lower resolution / particle counts, still animate. */
  preview?: boolean
  /** Overlay mode: palette.bg is 'transparent' — draw the effect without a full-bleed background. */
  overlay?: boolean
}

/** Audio-reactive background drawn BEHIND the lyric theme. Reads audio via useAudioRef() from lib/audio. */
export type VisualizerDef = {
  id: string
  name: string
  blurb: string
  Component: React.ComponentType<VisualizerProps>
}
