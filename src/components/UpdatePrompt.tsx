import { clsx } from 'clsx'
import { Download } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import type { Updater } from '../lib/update'

const button = 'press rounded-lg px-3 py-1 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-white/60'

/**
 * A small card in the bottom-left corner when a new version is out: Update installs it and
 * restarts, Later hides it until the next launch. Never covers the lyrics' centre.
 */
export function UpdatePrompt({ updater }: { updater: Updater }) {
  const { state, install, later } = updater
  const reduce = useReducedMotion()
  const open = state.kind !== 'idle'

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="update"
          role="status"
          aria-live="polite"
          initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 8 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 8 }}
          transition={{ type: 'spring', stiffness: 420, damping: 34 }}
          className="glass fixed bottom-4 left-4 z-40 w-72 rounded-2xl p-4 text-white"
        >
          <div className="flex items-start gap-2">
            <Download className="mt-0.5 size-[1em] shrink-0 text-sm text-white/70" aria-hidden />
            <div className="min-w-0 flex-1 text-sm">
              {state.kind === 'available' && (
                <>
                  <div className="font-medium">Version {state.version} is ready</div>
                  <div className="pt-1 text-xs text-white/60">Lyric Room restarts to finish. Your settings stay.</div>
                </>
              )}
              {state.kind === 'downloading' && (
                <>
                  <div className="font-medium">
                    Downloading {state.version}
                    {state.progress !== null && ` · ${Math.round(state.progress * 100)}%`}
                  </div>
                  <div
                    className="mt-2 h-1 overflow-hidden rounded-sm bg-white/20"
                    role="progressbar"
                    aria-label="Update download"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={state.progress === null ? undefined : Math.round(state.progress * 100)}
                  >
                    <div
                      className={clsx('h-full origin-left bg-white/90', state.progress === null && 'animate-pulse')}
                      style={{ transform: `scaleX(${state.progress ?? 0.15})` }}
                    />
                  </div>
                </>
              )}
              {state.kind === 'restarting' && <div className="font-medium">Installing {state.version}…</div>}
              {state.kind === 'error' && (
                <>
                  <div className="font-medium">Couldn't update to {state.version}</div>
                  <div className="line-clamp-2 pt-1 text-xs break-words text-white/60">{state.message}</div>
                </>
              )}
            </div>
          </div>
          {(state.kind === 'available' || state.kind === 'error') && (
            <div className="flex justify-end gap-2 pt-4">
              <button type="button" onClick={later} className={clsx(button, 'text-white/80 hover:bg-white/10')}>
                Later
              </button>
              <button type="button" onClick={install} className={clsx(button, 'bg-white text-black hover:bg-white/90')}>
                {state.kind === 'error' ? 'Try again' : 'Update'}
              </button>
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  )
}
