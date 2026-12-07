import * as Dialog from '@radix-ui/react-dialog'
import { AnimatePresence, motion, useReducedMotion, useSpring, type MotionValue } from 'motion/react'
import {
  Check,
  MonitorUp,
  MousePointerClick,
  Music,
  Palette,
  Play,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  type LucideIcon,
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type SVGProps } from 'react'
import { miniShortcut, overlayShortcut } from '../lib/desktop'

/**
 * First-launch walkthrough: a spotlight that dims everything except one real control, with a
 * small card next to it. Steps whose `data-tour` target isn't on screen are skipped.
 */

type Step = {
  id: string
  /** `data-tour` values to highlight (their rects are joined). None: the card sits in the middle. */
  targets?: string[]
  icon: LucideIcon
  title: string
  body: string
}

const STEPS: Step[] = [
  {
    id: 'welcome',
    icon: Sparkles,
    title: 'Welcome to Lyric Room',
    body: 'Lyrics that move with your music. It follows Spotify on this computer by itself. Until something plays, you see a demo song.',
  },
  {
    id: 'song',
    targets: ['song'],
    icon: Music,
    title: 'Now playing',
    body: 'The song and artist show here, so you always know what is on.',
  },
  {
    id: 'playback',
    targets: ['playback'],
    icon: Play,
    title: 'Play, pause, skip',
    body: 'Control the music without leaving the app. Space also plays and pauses.',
  },
  {
    id: 'styles',
    targets: ['styles'],
    icon: Palette,
    title: 'Pick a style',
    body: 'Use the arrows or the ← → keys to switch styles, or click the name to open the style library.',
  },
  {
    id: 'settings',
    targets: ['settings'],
    icon: SlidersHorizontal,
    title: 'Make it yours',
    body: 'Change the colours and size, or search for a font. If lyrics run early or late, nudge the timing.',
  },
  {
    id: 'devices',
    targets: ['devices'],
    icon: Smartphone,
    title: 'Phone and other devices',
    body: 'Playing Spotify on your phone? Sign in to Spotify here and the lyrics follow it too.',
  },
  {
    id: 'screens',
    targets: ['screen2', 'mini', 'overlay'],
    icon: MonitorUp,
    title: 'Second screen, miniplayer and overlay',
    body: `Put the lyrics on another screen, shrink them to a small player that stays on top (${miniShortcut}), or float them over your desktop (${overlayShortcut}).`,
  },
  {
    id: 'jump',
    icon: MousePointerClick,
    title: 'Jump back',
    body: 'Click an earlier line to jump back to it. The top bar hides when the mouse is still. Move the mouse to bring it back.',
  },
  {
    id: 'done',
    icon: Check,
    title: "You're all set",
    body: 'Play a song and enjoy. To see this tour again, use the ? button in the top bar.',
  },
]

type Rect = { x: number; y: number; w: number; h: number; r: number }

/** Space between the highlighted control and the edge of the cut-out. */
const HOLE_PAD = 8
/** Cut-out corner for targets without their own radius. */
const HOLE_RADIUS = 16

/** A target's corner radius in px (its top-left corner; our controls round all corners alike). */
const radiusOf = (el: Element) => parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0
/** Card distance from the cut-out and from the window edges. */
const GAP = 16
const MARGIN = 16
const SPRING = { stiffness: 420, damping: 40, mass: 0.9 }
/** Only one tour is ever mounted, so a fixed id is safe. */
const MASK_ID = 'onboarding-spotlight-mask'
const CARD_SPRING = { type: 'spring', stiffness: 460, damping: 34, mass: 0.8 } as const

function targetsOf(step: Step): Element[] {
  if (!step.targets) return []
  return step.targets.flatMap((t) =>
    Array.from(document.querySelectorAll(`[data-tour="${t}"]`)).filter((el) => {
      const r = el.getBoundingClientRect()
      // Laid out and at least partly inside the window (a narrow window can push controls off).
      return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight
    }),
  )
}

/** A step can show if it needs no target, or at least one of its targets is laid out. */
const isAvailable = (step: Step) => !step.targets || targetsOf(step).length > 0

/** The joined, padded rect of a step's targets, kept inside the window; null when it has none. */
function holeFor(step: Step): Rect | null {
  const els = targetsOf(step)
  if (els.length === 0) return null
  const rs = els.map((el) => el.getBoundingClientRect())
  const vw = window.innerWidth
  const vh = window.innerHeight
  const left = Math.max(4, Math.min(...rs.map((r) => r.left)) - HOLE_PAD)
  const top = Math.max(4, Math.min(...rs.map((r) => r.top)) - HOLE_PAD)
  const right = Math.min(vw - 4, Math.max(...rs.map((r) => r.right)) + HOLE_PAD)
  const bottom = Math.min(vh - 4, Math.max(...rs.map((r) => r.bottom)) + HOLE_PAD)
  // Concentric: the cut-out's corner is the target's own corner plus the padding around it.
  const inner = Math.max(...els.map(radiusOf))
  const r = inner > 0 ? inner + HOLE_PAD : HOLE_RADIUS
  return { x: left, y: top, w: Math.max(0, right - left), h: Math.max(0, bottom - top), r }
}

/** Card below the cut-out (or above if there's no room), centred on it and kept inside the window. */
function cardPosition(hole: Rect | null, cw: number, ch: number) {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const clampX = (x: number) => Math.max(MARGIN, Math.min(x, vw - cw - MARGIN))
  const clampY = (y: number) => Math.max(MARGIN, Math.min(y, vh - ch - MARGIN))
  if (!hole) return { x: clampX((vw - cw) / 2), y: clampY((vh - ch) / 2) }
  const below = hole.y + hole.h + GAP
  const above = hole.y - GAP - ch
  const y = below + ch <= vh - MARGIN || above < MARGIN ? below : above
  return { x: clampX(hole.x + hole.w / 2 - cw / 2), y: clampY(y) }
}

type HoleBox = { x: MotionValue<number>; y: MotionValue<number>; w: MotionValue<number>; h: MotionValue<number>; r: MotionValue<number> }

/**
 * The cut-out shape. Springs write the rect's geometry straight to its SVG attributes (no React
 * renders, and no reliance on CSS geometry properties, which not every WebView supports on SVG).
 */
function HoleRect({ box, ...rest }: { box: HoleBox } & SVGProps<SVGRectElement>) {
  const ref = useRef<SVGRectElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const pairs = [
      ['x', box.x],
      ['y', box.y],
      ['width', box.w],
      ['height', box.h],
      ['rx', box.r],
      ['ry', box.r],
    ] as const
    const write = () => pairs.forEach(([attr, v]) => el.setAttribute(attr, String(Math.max(0, v.get()))))
    write()
    const offs = pairs.map(([, v]) => v.on('change', write))
    return () => offs.forEach((off) => off())
  }, [box])
  return <rect ref={ref} {...rest} />
}

export function Onboarding({ open, onClose }: { open: boolean; onClose: () => void }) {
  const reduced = useReducedMotion() ?? false
  const [index, setIndex] = useState(0)
  // Steps that can show right now (by id), for the counter. Updated as the layout changes.
  const [available, setAvailable] = useState<string[]>(() => STEPS.map((s) => s.id))
  const indexRef = useRef(index)
  useLayoutEffect(() => {
    indexRef.current = index
  }, [index])
  // Start from the first step every time the tour opens.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setIndex(0)
  }

  const cardRef = useRef<HTMLDivElement>(null)
  const nextRef = useRef<HTMLButtonElement>(null)
  // Spotlight and card follow springs; the first placement after opening jumps instead.
  const holeX = useSpring(0, SPRING)
  const holeY = useSpring(0, SPRING)
  const holeW = useSpring(0, SPRING)
  const holeH = useSpring(0, SPRING)
  const holeR = useSpring(HOLE_RADIUS, SPRING)
  const cardX = useSpring(0, SPRING)
  const cardY = useSpring(0, SPRING)
  const placed = useRef(false)
  const hole = useMemo(() => ({ x: holeX, y: holeY, w: holeW, h: holeH, r: holeR }), [holeX, holeY, holeW, holeH, holeR])

  // The next opening places the spotlight and card without sliding in from the last spot.
  useEffect(() => {
    if (!open) return
    return () => {
      placed.current = false
    }
  }, [open])

  const step = STEPS[Math.max(0, index)]

  const moveTo = useCallback((i: number) => {
    // Update now so quick repeated presses each move one step.
    indexRef.current = i
    setIndex(i)
    // Back disappears on the first step; keep focus on a button that's still there.
    if (STEPS.slice(0, i).every((s) => !isAvailable(s))) nextRef.current?.focus()
  }, [])

  // Measure only when something can have moved: a new step, a resize, the target or its row
  // changing size, and a few settle checks after a step change (the style pill morph, fonts).
  useLayoutEffect(() => {
    if (!open) return
    const measure = () => {
      const ids = STEPS.filter(isAvailable).map((s) => s.id)
      setAvailable((prev) => (prev.join() === ids.join() ? prev : ids))
      // Target gone (e.g. the window got narrower): go on to the next step that can show, else back.
      if (!ids.includes(step.id)) {
        const at = indexRef.current
        const after = STEPS.findIndex((s, i) => i > at && ids.includes(s.id))
        const before = STEPS.findLastIndex((s, i) => i < at && ids.includes(s.id))
        const to = after !== -1 ? after : before
        if (to !== -1) moveTo(to)
        return
      }
      const hole = holeFor(step)
      const vw = window.innerWidth
      const vh = window.innerHeight
      const h = hole ?? { x: vw / 2, y: vh / 2, w: 0, h: 0, r: HOLE_RADIUS }
      const card = cardRef.current
      const pos = card ? cardPosition(hole, card.offsetWidth, card.offsetHeight) : null
      const jump = reduced || !placed.current
      const set = (v: typeof holeX, n: number) => (jump ? v.jump(n) : v.set(n))
      set(holeX, h.x)
      set(holeY, h.y)
      set(holeW, h.w)
      set(holeH, h.h)
      set(holeR, h.r)
      if (pos) {
        set(cardX, pos.x)
        set(cardY, pos.y)
        placed.current = true
      }
    }
    measure()
    const timers = [120, 320, 640].map((ms) => window.setTimeout(measure, ms))
    window.addEventListener('resize', measure)
    const ro = new ResizeObserver(measure)
    for (const el of targetsOf(step)) {
      ro.observe(el)
      if (el.parentElement) ro.observe(el.parentElement)
    }
    if (cardRef.current) ro.observe(cardRef.current)
    return () => {
      timers.forEach(clearTimeout)
      window.removeEventListener('resize', measure)
      ro.disconnect()
    }
  }, [open, step, reduced, moveTo, holeX, holeY, holeW, holeH, holeR, cardX, cardY])

  const go = useCallback(
    (dir: 1 | -1) => {
      let i = indexRef.current + dir
      while (i >= 0 && i < STEPS.length && !isAvailable(STEPS[i])) i += dir
      if (i >= STEPS.length) return onClose()
      if (i < 0) return
      moveTo(i)
    },
    [onClose, moveTo],
  )

  // While the tour is open its keys win: the app's own shortcuts (←/→ styles, Space play,
  // [ ] timing, Esc) never see them. Tab still reaches the dialog's focus trap.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') return
      e.stopPropagation()
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        go(1)
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        go(-1)
      } else if (e.key === 'Enter') {
        // Enter on a focused button (Back, Skip) presses that button instead.
        if (e.target instanceof HTMLElement && e.target.closest('button')) return
        e.preventDefault()
        go(1)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, go, onClose])

  const shown = available.indexOf(step.id)
  const number = shown === -1 ? 1 : shown + 1
  const total = Math.max(1, available.length)
  const first = number === 1
  const last = number === total
  const Icon = step.icon
  const fade = reduced ? { duration: 0 } : { duration: 0.2 }

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal forceMount>
        <AnimatePresence>
          {open && (
            <Dialog.Overlay forceMount asChild key="spotlight">
              <motion.div
                className="fixed inset-0 z-[60]"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={fade}
              >
                {/* Plain dim layer with a rounded cut-out from an SVG mask, plus a faint ring around it. */}
                <svg aria-hidden className="pointer-events-none fixed inset-0 size-full">
                  <defs>
                    <mask id={MASK_ID}>
                      <rect width="100%" height="100%" fill="white" />
                      <HoleRect box={hole} fill="black" />
                    </mask>
                  </defs>
                  <rect width="100%" height="100%" fill="black" fillOpacity={0.64} mask={`url(#${MASK_ID})`} />
                  <HoleRect box={hole} fill="none" stroke="white" strokeOpacity={0.24} />
                </svg>
              </motion.div>
            </Dialog.Overlay>
          )}
          {open && (
            <Dialog.Content
              forceMount
              asChild
              key="card"
              onEscapeKeyDown={(e) => e.preventDefault()}
              onInteractOutside={(e) => e.preventDefault()}
              onOpenAutoFocus={(e) => {
                e.preventDefault()
                nextRef.current?.focus()
              }}
            >
              <motion.div
                ref={cardRef}
                className="fixed top-0 left-0 z-[61] w-[min(320px,calc(100vw-32px))] text-white outline-none"
                style={{ x: cardX, y: cardY }}
              >
                <motion.div
                  className="rounded-3xl border border-white/10 bg-[#141414] p-4 shadow-[0_16px_48px_rgb(0_0_0/0.5)]"
                  initial={reduced ? false : { opacity: 0, scale: 0.97 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={reduced ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, scale: 0.97 }}
                  transition={reduced ? { duration: 0 } : CARD_SPRING}
                >
                  <div className="flex items-center justify-between gap-2 pb-2 text-xs text-white/50">
                    <span className="flex items-center gap-1 font-medium tracking-wide uppercase">
                      <Icon aria-hidden className="size-[1.25em]" />
                      Tour
                    </span>
                    <span className="tabular-nums" aria-hidden>
                      {number} of {total}
                    </span>
                  </div>
                  <motion.div
                    key={step.id}
                    initial={reduced ? false : { opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={fade}
                  >
                    <Dialog.Title className="text-base font-semibold text-balance">{step.title}</Dialog.Title>
                    <Dialog.Description className="pt-1 text-sm text-pretty text-white/70">{step.body}</Dialog.Description>
                  </motion.div>
                  <p className="sr-only" aria-live="polite">
                    Step {number} of {total}: {step.title}
                  </p>
                  <div className="flex items-center gap-2 pt-4">
                    {!last && (
                      <button
                        type="button"
                        onClick={onClose}
                        className="press rounded-lg px-2 py-1 text-sm text-white/60 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/60"
                      >
                        Skip
                      </button>
                    )}
                    <span className="flex-1" />
                    {!first && (
                      <button
                        type="button"
                        onClick={() => go(-1)}
                        className="press rounded-lg bg-white/10 px-4 py-1 text-sm outline-none hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white/60"
                      >
                        Back
                      </button>
                    )}
                    <button
                      ref={nextRef}
                      type="button"
                      onClick={() => go(1)}
                      className="press rounded-lg bg-white px-4 py-1 text-sm font-medium text-black outline-none hover:bg-white/90 focus-visible:ring-2 focus-visible:ring-white/60"
                    >
                      {last ? 'Done' : first ? 'Show me' : 'Next'}
                    </button>
                  </div>
                </motion.div>
              </motion.div>
            </Dialog.Content>
          )}
        </AnimatePresence>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
