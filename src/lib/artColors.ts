import { useEffect, useState } from 'react'

export type ArtPalette = { bg: string; vibrant: string; accent: string }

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
    return { bg: hsl(avgH / n, Math.min(avgS / n, 0.1), 0.07), vibrant: 'hsl(0 0% 100%)', accent: 'hsl(0 0% 70%)' }
  }
  const top = ranked[0]
  const h1 = top.h / top.w
  const s1 = top.s / top.w
  const second = ranked.find((b) => Math.abs(b.h / b.w - h1) > 40) ?? top
  const h2 = second.h / second.w
  return {
    bg: hsl(h1, Math.min(0.55, s1), 0.09),
    vibrant: hsl(h1, Math.max(0.65, s1), 0.66),
    accent: hsl(h2, Math.max(0.55, second.s / second.w), 0.58),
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
  return src && state?.src === src ? state.p : null
}
