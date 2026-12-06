import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { Line, Lyrics } from './types'

/** Returns the current playback position in ms (already includes the user's timing offset). */
export type GetTime = () => number

const ClockContext = createContext<GetTime>(() => 0)
export const ClockProvider = ClockContext.Provider
export const useClock = () => useContext(ClockContext)

/** Re-renders every animation frame with the current time. Use for continuous progress (word fill, drift). */
export function useNow(active = true): number {
  const getTime = useClock()
  const [t, setT] = useState(getTime)
  useEffect(() => {
    if (!active) return
    let raf = 0
    const tick = () => {
      setT(getTime())
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [getTime, active])
  return t
}

export function findLineIndex(lines: Line[], t: number): number {
  // Binary search: last line with start <= t.
  let lo = 0
  let hi = lines.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid].start <= t) {
      ans = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return ans
}

export function findWordIndex(line: Line | undefined, t: number): number {
  if (!line) return -1
  let idx = -1
  for (let i = 0; i < line.words.length; i++) {
    if (line.words[i].start <= t) idx = i
    else break
  }
  return idx
}

export type Cursor = {
  /** Index of the current line, -1 before the first line. */
  lineIndex: number
  /** Index of the latest word started in the current line, -1 if none yet. */
  wordIndex: number
}

/**
 * Re-renders only when the current line or word changes.
 * For unsynced lyrics it always returns { lineIndex: -1, wordIndex: -1 }.
 */
export function useLyricCursor(lyrics: Lyrics): Cursor {
  const getTime = useClock()
  const [cursor, setCursor] = useState<Cursor>({ lineIndex: -1, wordIndex: -1 })
  const last = useRef(cursor)
  useEffect(() => {
    if (!lyrics.synced) return
    let raf = 0
    const tick = () => {
      const t = getTime()
      const li = findLineIndex(lyrics.lines, t)
      const wi = findWordIndex(lyrics.lines[li], t)
      if (li !== last.current.lineIndex || wi !== last.current.wordIndex) {
        last.current = { lineIndex: li, wordIndex: wi }
        setCursor(last.current)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [getTime, lyrics])
  return cursor
}

/** 0..1 progress of a time span, clamped. */
export const progress = (t: number, start: number, end: number) =>
  end <= start ? (t >= start ? 1 : 0) : Math.min(1, Math.max(0, (t - start) / (end - start)))
