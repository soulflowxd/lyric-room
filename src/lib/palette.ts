import type { ArtPalette } from './artColors'
import type { Settings } from './settings'
import type { ArtTone, Palette, ThemeDef } from './types'

/** Rough perceived lightness of a CSS colour (0..1), via the browser's own parser. */
function lightness(color: string): number {
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) return 1
  ctx.fillStyle = '#000'
  ctx.fillStyle = color
  ctx.fillRect(0, 0, 1, 1)
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
  if (a === 0) return 1
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
}

export function resolvePalette(
  theme: ThemeDef,
  settings: Settings,
  art: ArtPalette | null,
  overlay: boolean,
  /** Drawn over the dimmed album cover backdrop, so text must be light. */
  onArt = false,
): Palette {
  let p: Palette = { ...theme.palette }
  if (settings.matchArt && art && !settings.noArtStyles.includes(theme.id)) {
    if (theme.keepColors) {
      // Only the keys the style says may follow the cover, in a tone that suits each one.
      for (const [key, tone] of Object.entries(theme.artColors ?? {}) as [keyof Palette, ArtTone][]) p[key] = art[tone]
    } else {
      p = { ...p, bg: art.bg, highlight: art.vibrant, accent: art.accent }
      // Art backgrounds are always dark, so make sure body text stays light.
      if (lightness(p.text) < 0.5) p = { ...p, text: 'rgba(255,255,255,0.92)', secondary: 'rgba(255,255,255,0.45)' }
    }
  }
  if (settings.colors) p = { ...p, ...settings.colors }
  if (onArt) {
    // The dimmed cover is dark; so is the colour under it (seen while it loads or crossfades).
    p = { ...p, bg: art?.bg ?? '#0b0b0d' }
    if (lightness(p.text) < 0.5) p = { ...p, text: 'rgba(255,255,255,0.92)', secondary: 'rgba(255,255,255,0.5)' }
  }
  if (overlay) {
    // Over an unknown desktop, dark text disappears. Force light text.
    if (lightness(p.text) < 0.5) p = { ...p, text: '#ffffff', secondary: 'rgba(255,255,255,0.6)' }
    p = { ...p, bg: 'transparent' }
  }
  return p
}
