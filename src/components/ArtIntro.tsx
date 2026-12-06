import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useState } from 'react'
import type { Track } from '../lib/types'

/** How long the cover stays up before handing over to the lyrics. */
const HOLD_MS = 2600

/**
 * When a new song starts, flash its album cover full-screen (blurred cover behind,
 * the cover itself in the middle, title and artist below), then fade into the lyrics.
 */
export function ArtIntro({ track, overlay }: { track: Track; overlay: boolean }) {
  const reduce = useReducedMotion()
  // Which track's intro has finished. The intro shows for any track that isn't done yet.
  const [doneFor, setDoneFor] = useState<string | null>(null)

  useEffect(() => {
    if (!track.id) return
    const id = track.id
    const t = setTimeout(() => setDoneFor(id), HOLD_MS)
    return () => clearTimeout(t)
  }, [track.id])

  const visible = !!track.id && doneFor !== track.id
  const size = 'min(46vmin, 440px)'

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          key={track.id}
          aria-hidden
          className="pointer-events-none fixed inset-0 z-[15] grid place-items-center overflow-hidden"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: reduce ? 0.2 : 0.55, ease: [0.4, 0, 0.2, 1] } }}
          transition={{ duration: reduce ? 0.2 : 0.35 }}
          style={{ background: overlay ? 'transparent' : '#050507' }}
        >
          {!overlay && track.artUrl && (
            <img
              src={track.artUrl}
              alt=""
              className="absolute inset-[-10%] h-[120%] w-[120%] object-cover"
              style={{ filter: 'blur(64px) saturate(1.4) brightness(0.55)' }}
            />
          )}
          <motion.div
            className="relative flex flex-col items-center gap-4 px-8 text-center"
            initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 1.06, filter: 'blur(8px)' }}
            transition={reduce ? { duration: 0.2 } : { type: 'spring', stiffness: 260, damping: 26 }}
          >
            {track.artUrl ? (
              <img
                src={track.artUrl}
                alt=""
                className="rounded-2xl object-cover shadow-[0_24px_80px_rgba(0,0,0,0.6)]"
                style={{ width: size, height: size }}
              />
            ) : (
              <div
                className="grid place-items-center rounded-2xl bg-gradient-to-br from-white/20 to-white/5 text-white/70 shadow-[0_24px_80px_rgba(0,0,0,0.6)]"
                style={{ width: size, height: size, fontSize: 'calc(min(46vmin, 440px) * 0.3)' }}
              >
                ♪
              </div>
            )}
            <div style={{ textShadow: '0 2px 16px rgba(0,0,0,0.6)' }}>
              <div className="text-[clamp(20px,3.2vmin,36px)] leading-tight font-bold text-white">{track.title}</div>
              <div className="pt-1 text-[clamp(14px,2vmin,22px)] text-white/70">{track.artist}</div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
