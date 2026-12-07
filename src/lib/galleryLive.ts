import { createContext, useContext, useEffect, useState } from 'react'

/**
 * Whether the style library may run its live previews. The pop-up sets it to false while it is
 * morphing open and again the moment it starts closing, so ~30 heavy previews never mount, run or
 * unmount during the animation. Outside a provider it is true, so <Gallery> also works on its own.
 */
const GalleryLiveContext = createContext(true)
export const GalleryLiveProvider = GalleryLiveContext.Provider
export const useGalleryLive = () => useContext(GalleryLiveContext)

// One preview mounts per frame, so opening the library never turns into a single long task.
// (Not a transition: the running previews' own updates would keep interrupting it and starve it.)
const queue: Array<() => void> = []
let raf = 0
function pump() {
  raf = 0
  queue.shift()?.()
  if (queue.length) raf = requestAnimationFrame(pump)
}

/**
 * True once `want` has been true for this component's turn in a shared one-per-frame queue.
 * Turns false in the same render `want` does, so teardown is never delayed.
 */
export function useStaggeredMount(want: boolean): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => {
    if (!want) return
    const go = () => setOn(true)
    queue.push(go)
    if (!raf) raf = requestAnimationFrame(pump)
    return () => {
      const i = queue.indexOf(go)
      if (i >= 0) queue.splice(i, 1)
      setOn(false)
    }
  }, [want])
  return want && on
}

/** True while `el` is within (or close to) the visible part of `root`. */
export function useInView(el: Element | null, root: Element | null, margin = '25% 0px'): boolean {
  const [inView, setInView] = useState(false)
  useEffect(() => {
    if (!el || !root) return
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { root, rootMargin: margin })
    io.observe(el)
    return () => io.disconnect()
  }, [el, root, margin])
  return inView
}
