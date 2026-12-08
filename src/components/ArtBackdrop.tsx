import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useState } from 'react'
import { blurredArt } from '../lib/artColors'

/**
 * The album cover, blurred and dimmed, filling the scene behind the lyrics. Crossfades when the
 * song changes, once the new cover is ready. The blur is done once on a tiny copy (blurredArt),
 * not as a full-window CSS filter, so it costs nothing per frame.
 */
export function ArtBackdrop({ src }: { src: string }) {
  const reduce = useReducedMotion()
  const [ready, setReady] = useState<{ src: string; url: string } | null>(null)
  useEffect(() => {
    let live = true
    blurredArt(src)
      .then((url) => live && setReady({ src, url }))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [src])

  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      <AnimatePresence>
        {ready && (
          <motion.div
            key={ready.src}
            className="absolute inset-0 bg-cover bg-center"
            style={{ backgroundImage: `url("${ready.url}")` }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduce ? 0.2 : 0.9, ease: [0.4, 0, 0.2, 1] }}
          />
        )}
      </AnimatePresence>
      {/* A soft vignette keeps the edges calm behind the glow and the top bar. */}
      <div className="absolute inset-0 bg-[radial-gradient(120%_100%_at_50%_50%,transparent_40%,rgba(0,0,0,0.45))]" />
    </div>
  )
}
