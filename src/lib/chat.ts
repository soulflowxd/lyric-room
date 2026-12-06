import type { Line } from './types'

export type Side = 0 | 1 // 0 = received (left), 1 = sent (right)

/** Small seeded PRNG (mulberry32-style) so a song always lays out the same way. */
export function rng(seed: number) {
  let a = (seed * 2654435761) >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Stable per-song seed from the lyric text: same song → same chat, different songs differ. */
export function songSeed(lines: Line[]): number {
  let h = 2166136261
  for (const l of lines) {
    for (let i = 0; i < l.text.length; i++) h = Math.imul(h ^ l.text.charCodeAt(i), 16777619)
    h = Math.imul(h ^ 10, 16777619)
  }
  return h >>> 0
}

/** Run length for one sender: mostly 1–3 messages, sometimes a longer burst. */
function runLength(r: () => number): number {
  const x = r()
  if (x < 0.28) return 1
  if (x < 0.58) return 2
  if (x < 0.8) return 3
  if (x < 0.93) return 4
  return 5
}

/**
 * Who "sends" each line. Runs per sender vary (1–5) so it reads like a real back-and-forth,
 * and an instrumental gap always hands the turn over.
 */
export function chatSides(lines: Line[]): Side[] {
  const r = rng(songSeed(lines))
  const sides: Side[] = []
  let s: Side = r() < 0.5 ? 0 : 1
  let left = runLength(r)
  let used = 0
  lines.forEach((l, i) => {
    if (l.gap) {
      if (used) {
        s = (s ^ 1) as Side
        left = runLength(r)
        used = 0
      }
      sides[i] = s
      return
    }
    if (used >= left) {
      s = (s ^ 1) as Side
      left = runLength(r)
      used = 0
    }
    sides[i] = s
    used++
  })
  return sides
}
