import { useSyncExternalStore } from 'react'

/**
 * How fast lyric styles animate and how fast visualizers move, as multipliers (1 = as designed).
 * Kept outside React state so the visualizers' animation loops can read them every frame.
 */
export const ANIM_SPEED = { min: 0.25, max: 2, step: 0.05 } as const
export const VIZ_SPEED = { min: 0.1, max: 1.5, step: 0.05 } as const

const clamp = (v: unknown, r: { min: number; max: number }) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(r.max, Math.max(r.min, v)) : 1
export const clampAnimSpeed = (v: unknown) => clamp(v, ANIM_SPEED)
export const clampVizSpeed = (v: unknown) => clamp(v, VIZ_SPEED)

let anim = 1
let viz = 1
const listeners = new Set<() => void>()

export function setSpeeds(nextAnim: number, nextViz: number) {
  viz = clampVizSpeed(nextViz)
  const a = clampAnimSpeed(nextAnim)
  if (a === anim) return
  anim = a
  listeners.forEach((l) => l())
}

/** Visualizer speed, read by the shared canvas loop on every frame. */
export const getVizSpeed = () => viz

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
/** Lyric animation speed; re-renders when it changes. */
export const useAnimSpeed = () => useSyncExternalStore(subscribe, () => anim)

/** "1×", "0.5×", "1.25×". */
export const speedLabel = (v: number) => `${Number(v.toFixed(2))}×`

/** Lyric animation speed outside React (imperative animations). */
export const getAnimSpeed = () => anim
