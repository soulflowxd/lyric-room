import { animate as baseAnimate, motion as baseMotion } from 'motion/react'
import { createElement, type ComponentType } from 'react'
import { getAnimSpeed, useAnimSpeed } from './speed'

/**
 * The animation library as the lyric styles use it, with one addition: every animation's timing
 * follows the "Animation speed" setting. Styles import from here instead of 'motion/react'.
 * At 1× nothing is touched, so each style looks exactly as designed.
 */
export * from 'motion/react'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const TIMES = new Set(['duration', 'delay', 'repeatDelay', 'visualDuration'])

/** A transition running `k` times as fast. Springs keep their shape: stiffness × k², damping × k. */
export function scaleTransition<T>(t: T, k: number): T {
  if (!isObj(t) || k === 1) return t
  const o: Obj = { ...t }
  for (const [key, v] of Object.entries(o)) {
    if (TIMES.has(key) && typeof v === 'number') o[key] = v / k
    // Per-value transitions ({ opacity: {...}, layout: {...}, default: {...} }).
    else if (isObj(v)) o[key] = scaleTransition(v, k)
  }
  const spring = o.type === 'spring' || (o.type === undefined && ('stiffness' in o || 'damping' in o || 'mass' in o || 'bounce' in o))
  if (spring && o.duration === undefined && o.visualDuration === undefined) {
    if ('bounce' in o && !('stiffness' in o)) {
      // A bounce-only spring runs for motion's default 0.8s.
      o.duration = 0.8 / k
    } else {
      o.stiffness = (typeof o.stiffness === 'number' ? o.stiffness : 100) * k * k
      o.damping = (typeof o.damping === 'number' ? o.damping : 10) * k
    }
  }
  return o as T
}

/** A target ({ opacity: 0, transition: {...} }) with its own transition scaled. */
const scaleTarget = (target: unknown, k: number): unknown =>
  isObj(target) && isObj(target.transition) ? { ...target, transition: scaleTransition(target.transition, k) } : target

const scaleVariants = (variants: unknown, k: number): unknown => {
  if (!isObj(variants)) return variants
  const out: Obj = {}
  for (const [label, v] of Object.entries(variants)) {
    out[label] =
      typeof v === 'function' ? (...args: unknown[]) => scaleTarget((v as (...a: unknown[]) => unknown)(...args), k) : scaleTarget(v, k)
  }
  return out
}

const TARGETS = ['initial', 'animate', 'exit', 'whileHover', 'whileTap', 'whileFocus', 'whileInView', 'whileDrag']

function scaleProps(props: Obj, k: number): Obj {
  // No transition given: leave motion's own defaults alone (they differ per value type).
  const out: Obj = 'transition' in props ? { ...props, transition: scaleTransition(props.transition, k) } : { ...props }
  for (const key of TARGETS) if (key in props) out[key] = scaleTarget(props[key], k)
  if ('variants' in props) out.variants = scaleVariants(props.variants, k)
  return out
}

/** True when an animation in these props loops (repeat), anywhere in its transitions. */
function loops(v: unknown, depth = 0): boolean {
  if (!isObj(v) || depth > 3) return false
  if (typeof v.repeat === 'number' && v.repeat > 0) return true
  return Object.values(v).some((x) => loops(x, depth + 1))
}

const wrapped = new Map<string, ComponentType<Obj>>()
function wrap(name: string, C: ComponentType<Obj>): ComponentType<Obj> {
  function Speedy(props: Obj) {
    const k = useAnimSpeed()
    const next = k === 1 ? props : scaleProps(props, k)
    // Motion restarts an animation only when its target changes, not its timing, so a loop that
    // is already running would keep its old speed: remount it when the speed changes.
    const restart = loops(props.transition) || TARGETS.some((t) => loops(props[t]))
    return createElement(C, restart ? { ...next, key: k } : next)
  }
  Speedy.displayName = `motion.${name}`
  return Speedy
}

/** `motion.div`, `motion.span`… that follow the animation speed. */
export const motion = new Proxy(baseMotion, {
  get(target, key, receiver) {
    const C = Reflect.get(target, key, receiver) as unknown
    if (typeof key !== 'string' || key === 'create' || C == null || (typeof C !== 'object' && typeof C !== 'function')) return C
    let W = wrapped.get(key)
    if (!W) {
      W = wrap(key, C as ComponentType<Obj>)
      wrapped.set(key, W)
    }
    return W
  },
}) as typeof baseMotion

/** Imperative `animate(value, to, transition)`, following the animation speed too. */
export const animate = ((...args: unknown[]) => {
  const k = getAnimSpeed()
  const last = args.length - 1
  if (k !== 1 && last >= 2 && isObj(args[last])) args[last] = scaleTransition(args[last], k)
  return (baseAnimate as (...a: unknown[]) => unknown)(...args)
}) as typeof baseAnimate
