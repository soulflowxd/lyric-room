import { motion, useIsPresent, useReducedMotion } from 'motion/react'
import { useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import { GalleryLiveProvider } from '../lib/galleryLive'

/** Longest the morph may take before the previews start anyway (e.g. it was interrupted). */
const SETTLE_FALLBACK_MS = 700

/**
 * The style library pop-up. It morphs out of the style pill through the shared `layoutId`, and it
 * keeps that morph cheap: the live previews only mount once the morph has settled, and they
 * unmount the moment it starts closing. With reduced motion it only fades.
 * Used as the asChild child of Radix Dialog.Content, so it passes the dialog's props and ref on.
 */
export function IslandPanel({ children, layoutId, onLayoutAnimationComplete, ...rest }: Omit<ComponentProps<typeof motion.div>, 'children'> & { children?: ReactNode }) {
  const reduce = !!useReducedMotion()
  const present = useIsPresent()
  const [settled, setSettled] = useState(reduce)

  useEffect(() => {
    if (settled) return
    const t = setTimeout(() => setSettled(true), SETTLE_FALLBACK_MS)
    return () => clearTimeout(t)
  }, [settled])

  const live = settled && present
  return (
    <motion.div
      {...rest}
      {...(reduce
        ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.15 } }
        : { layoutId })}
      onLayoutAnimationComplete={() => {
        setSettled(true)
        onLayoutAnimationComplete?.()
      }}
    >
      <GalleryLiveProvider value={live}>{children}</GalleryLiveProvider>
    </motion.div>
  )
}
