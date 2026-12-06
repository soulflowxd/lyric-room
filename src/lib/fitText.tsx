import { useEffect, useInsertionEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react'

/**
 * Multiply a CSS length by the current fit factor written by <Fit> (1 outside a Fit).
 * Use it for every font size inside a Fit so the content shrinks uniformly.
 */
export const fitSize = (len: string) => `calc(${len} * var(--fit, 1))`

type FitProps = {
  children: ReactNode
  /** Optional block shown above the fitted content (wraps normally, takes height from the fit area). */
  above?: ReactNode
  /** Gap between `above` and the content, in px. */
  gap?: number
  /** Padding of the fit area (CSS lengths). */
  padTop?: string
  padX?: string
  padBottom?: string
  /** Extra visual room the content needs beyond its layout box (pulse, shadows, glow): 1.06 = 6%. */
  headroom?: number
}

/**
 * Keeps its content inside the visible area: measures the content's real rendered size (fonts,
 * emoji, letter-spacing included) and writes a `--fit` factor (0..1] that font sizes built with
 * `fitSize()` multiply by. Re-measures on every render, on area/content resize and once fonts load.
 * The content box is `max-content` wide, so give rows `white-space: nowrap`.
 */
export function Fit({ children, above, gap = 0, padTop = '6cqh', padX = '6cqw', padBottom = '6cqh', headroom = 1.06 }: FitProps) {
  const areaRef = useRef<HTMLDivElement>(null)
  const aboveRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const kRef = useRef(1)

  const measureRef = useRef(() => {})
  measureRef.current = () => {
    const area = areaRef.current
    const inner = innerRef.current
    if (!area || !inner) return
    const cs = getComputedStyle(area)
    const availW = area.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
    const aboveH = aboveRef.current ? aboveRef.current.offsetHeight + gap : 0
    const availH = area.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - aboveH
    if (availW <= 0 || availH <= 0) return
    // Exiting children (AnimatePresence mode="popLayout" tags them with data-motion-pop-id and takes
    // them out of flow) keep the size they had, so a fading word never grows past the edge when
    // the next, shorter word raises --fit.
    for (const el of inner.querySelectorAll<HTMLElement>('[data-motion-pop-id]')) {
      if (!el.dataset.fitFrozen) {
        el.dataset.fitFrozen = '1'
        el.style.setProperty('--fit', kRef.current.toFixed(4))
      }
    }
    for (const el of inner.querySelectorAll<HTMLElement>('[data-fit-frozen]:not([data-motion-pop-id])')) {
      delete el.dataset.fitFrozen
      el.style.removeProperty('--fit')
    }
    // Sizes are (nearly) linear in --fit, so this converges in one or two passes.
    for (let pass = 0; pass < 3; pass++) {
      const w = inner.offsetWidth * headroom
      const h = inner.offsetHeight * headroom
      if (!w || !h) return
      const next = Math.max(0.05, Math.min(1, kRef.current * Math.min(availW / w, availH / h)))
      if (Math.abs(next - kRef.current) < 0.004) return
      kRef.current = next
      inner.style.setProperty('--fit', next.toFixed(4))
    }
  }

  // Every render (new word / line): measure synchronously before paint. The insertion effect runs
  // after this subtree's DOM is updated but BEFORE children's layout effects, so motion's layout
  // animations (Ladder, Label, Pair) measure the already-fitted size instead of animating towards
  // a stale, too-big box. On first mount the refs aren't attached yet, so the layout effect covers it.
  useInsertionEffect(() => measureRef.current())
  useLayoutEffect(() => measureRef.current())

  // Window resizes, content changes from inner animations (AnimatePresence), and font loading.
  useEffect(() => {
    let raf = 0
    const schedule = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => measureRef.current())
    }
    const ro = new ResizeObserver(schedule)
    if (areaRef.current) ro.observe(areaRef.current)
    if (innerRef.current) ro.observe(innerRef.current)
    if (aboveRef.current) ro.observe(aboveRef.current)
    let alive = true
    document.fonts?.ready.then(() => alive && schedule())
    document.fonts?.addEventListener?.('loadingdone', schedule)
    return () => {
      alive = false
      cancelAnimationFrame(raf)
      ro.disconnect()
      document.fonts?.removeEventListener?.('loadingdone', schedule)
    }
  }, [])

  const area: CSSProperties = {
    position: 'absolute',
    inset: 0,
    boxSizing: 'border-box',
    padding: `${padTop} ${padX} ${padBottom}`,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap,
    overflow: 'visible',
  }

  return (
    <div ref={areaRef} style={area}>
      {above != null && (
        <div ref={aboveRef} style={{ maxWidth: '100%', flexShrink: 0 }}>
          {above}
        </div>
      )}
      <div ref={innerRef} style={{ position: 'relative', width: 'max-content', flexShrink: 0 }}>
        {children}
      </div>
    </div>
  )
}
