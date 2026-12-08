import { useEffect, useState } from 'react'

import type { ArtTone } from './types'

/** Colours taken from album art, one per ArtTone (see types.ts). */
export type ArtPalette = Record<ArtTone, string>

type HSL = [number, number, number]

function rgbToHsl(r: number, g: number, b: number): HSL {
  r /= 255
  g /= 255
  b /= 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h * 60, s, l]
}

/** WCAG relative luminance of an HSL colour (h in degrees, s and l 0..1). */
function luminance(h: number, s: number, l: number): number {
  const a = s * Math.min(l, 1 - l)
  const f = (n: number) => {
    const k = (n + h / 30) % 12
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * f(0) + 0.7152 * f(8) + 0.0722 * f(4)
}

/** Lightest l (starting at `from`, stepping down) whose luminance is at most `max`. */
function darkEnough(h: number, s: number, from: number, max: number): number {
  // Whole percents, like hsl() writes them, so the rounded colour still meets the limit.
  const hr = Math.round(h)
  const sr = Math.round(s * 100) / 100
  let l = Math.round(from * 100)
  while (l > 5 && luminance(hr, sr, l / 100) > max) l--
  return l / 100
}

const hsl = (h: number, s: number, l: number) => `hsl(${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%)`

/** Pulls a dark background, a vibrant highlight and a second accent from album art. */
export async function extractPalette(src: string): Promise<ArtPalette | null> {
  const img = new Image()
  img.src = src
  await img.decode()
  const size = 32
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(img, 0, 0, size, size)
  const { data } = ctx.getImageData(0, 0, size, size)

  // Hue histogram weighted by saturation, ignoring near-greys.
  const bins = new Array<{ w: number; h: number; s: number; l: number }>(12).fill(null as never).map(() => ({ w: 0, h: 0, s: 0, l: 0 }))
  let avgH = 0
  let avgS = 0
  let n = 0
  for (let i = 0; i < data.length; i += 4) {
    const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2])
    avgH += h
    avgS += s
    n++
    if (s < 0.18 || l < 0.08 || l > 0.94) continue
    const b = bins[Math.floor(h / 30) % 12]
    const w = s * (1 - Math.abs(l - 0.5))
    b.w += w
    b.h += h * w
    b.s += s * w
    b.l += l * w
  }
  const ranked = bins.filter((b) => b.w > 0).sort((a, b) => b.w - a.w)
  if (!ranked.length) {
    // Monochrome art: neutral palette.
    const h = avgH / n
    const s = Math.min(avgS / n, 0.1)
    return {
      bg: hsl(h, s, 0.07),
      vibrant: 'hsl(0 0% 100%)',
      accent: 'hsl(0 0% 70%)',
      deep: hsl(h, s, 0.36),
      surface: hsl(h, s, 0.17),
      ink: hsl(h, s, 0.2),
    }
  }
  const top = ranked[0]
  const h1 = top.h / top.w
  const s1 = top.s / top.w
  const second = ranked.find((b) => Math.abs(b.h / b.w - h1) > 40) ?? top
  const h2 = second.h / second.w
  const sDeep = Math.round(Math.min(0.75, Math.max(0.45, s1)) * 100) / 100
  const sInk = Math.round(Math.min(0.7, Math.max(0.4, s1)) * 100) / 100
  return {
    bg: hsl(h1, Math.min(0.55, s1), 0.09),
    vibrant: hsl(h1, Math.max(0.65, s1), 0.66),
    accent: hsl(h2, Math.max(0.55, second.s / second.w), 0.58),
    // White text on it stays readable (contrast 4.5:1 or more).
    deep: hsl(h1, sDeep, darkEnough(h1, sDeep, 0.46, 0.18)),
    surface: hsl(h1, Math.min(0.3, s1), 0.17),
    // Readable on cream paper (contrast 4.5:1 or more against #f3efe6).
    ink: hsl(h1, sInk, darkEnough(h1, sInk, 0.36, 0.14)),
  }
}

export function useArtPalette(src: string | null): ArtPalette | null {
  const [state, setState] = useState<{ src: string; p: ArtPalette | null } | null>(null)
  useEffect(() => {
    if (!src) return
    let live = true
    extractPalette(src)
      .then((p) => live && setState({ src, p }))
      .catch(() => live && setState({ src, p: null }))
    return () => {
      live = false
    }
  }, [src])
  // While a new cover is being read, keep the previous colours instead of flashing back to the
  // style's defaults between songs.
  return src ? (state?.p ?? null) : null
}

/**
 * A small, pre-blurred and dimmed copy of the cover as a data URL, for the full-window backdrop.
 * Blurring once here is far cheaper than a CSS blur over the whole window on every frame.
 */
export async function blurredArt(src: string): Promise<string> {
  const img = new Image()
  img.src = src
  await img.decode()
  const size = 64
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return src
  const canFilter = typeof (ctx as { filter?: unknown }).filter === 'string'
  ctx.filter = 'blur(5px) saturate(1.3) brightness(0.45)'
  // Overdraw past the edges so the blur doesn't fade them to transparent.
  const pad = 12
  ctx.drawImage(img, -pad, -pad, size + pad * 2, size + pad * 2)
  ctx.filter = 'none'
  if (!canFilter) {
    // No canvas filters (older WebKit): dim by hand; scaling the tiny image up still softens it.
    ctx.fillStyle = 'rgba(0,0,0,0.55)'
    ctx.fillRect(0, 0, size, size)
  }
  return canvas.toDataURL('image/jpeg', 0.9)
}
