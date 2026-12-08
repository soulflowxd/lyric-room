import { AnimatePresence, motion, useReducedMotion } from 'motion/react'

/** A brief "Undid lyric size" pill at the bottom of the window after Ctrl+Z / Ctrl+Y. */
export function HistoryNotice({ notice }: { notice: { id: number; text: string } | null }) {
  const reduce = useReducedMotion()
  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-8 z-50 flex justify-center">
      <AnimatePresence>
        {notice && (
          <motion.div
            key={notice.id}
            initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ type: 'spring', stiffness: 520, damping: 36 }}
            className="glass rounded-full px-4 py-1 text-sm text-white"
          >
            {notice.text}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
