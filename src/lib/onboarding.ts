import { useCallback, useEffect, useState } from 'react'

/** Set once the first-launch tour has been finished or skipped. */
const SEEN_KEY = 'lyricroom.onboarding.v1'
/** Fired by "Show the tour again" (anywhere in the UI) to replay the tour. */
const SHOW_EVENT = 'lyricroom:show-tour'
/** Let the first frame of lyrics paint before the tour dims the window. */
const FIRST_LAUNCH_DELAY_MS = 600

/** Also set in memory, in case storage refuses the write (full). */
let seenThisRun = false

function hasSeen(): boolean {
  if (seenThisRun) return true
  try {
    return localStorage.getItem(SEEN_KEY) !== null
  } catch {
    // Storage blocked: don't nag on every launch.
    return true
  }
}

function markSeen() {
  seenThisRun = true
  try {
    localStorage.setItem(SEEN_KEY, new Date().toISOString())
  } catch {
    // Ignore: worst case the tour shows again next launch.
  }
}

/** Replays the walkthrough. */
export function showTour() {
  window.dispatchEvent(new Event(SHOW_EVENT))
}

/**
 * First-launch walkthrough state. `allowed` is false on the second-screen window and in overlay
 * mode: the tour never shows there, and closes if overlay turns on mid-tour.
 */
export function useOnboarding(allowed: boolean) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!allowed || hasSeen()) return
    const t = setTimeout(() => {
      setOpen(true)
      // Counted as seen once it has shown, so closing the app mid-tour doesn't bring it back on
      // every launch. The "?" button replays it.
      markSeen()
    }, FIRST_LAUNCH_DELAY_MS)
    return () => clearTimeout(t)
  }, [allowed])

  // Miniplayer or overlay turned on mid-tour: end it rather than resume it later.
  useEffect(() => {
    if (!allowed) setOpen(false)
  }, [allowed])

  useEffect(() => {
    if (!allowed) return
    const on = () => setOpen(true)
    window.addEventListener(SHOW_EVENT, on)
    return () => window.removeEventListener(SHOW_EVENT, on)
  }, [allowed])

  const finish = useCallback(() => {
    setOpen(false)
    markSeen()
  }, [])

  return { open: open && allowed, finish }
}
