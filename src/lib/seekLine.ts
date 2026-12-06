import { createContext, useCallback, useContext, type KeyboardEvent, type MouseEvent } from 'react'
import type { Lyrics } from './types'

/**
 * "Click a lyric line to jump there". App provides a function that seeks the player to a
 * lyric time (ms from the start of the track, as in `Line.start`); themes spread the props
 * from `useSeekLine` onto each line element. Hover/focus styling lives in index.css
 * (`[data-seek]`), so themes need no extra code.
 */
const SeekLineContext = createContext<((lyricMs: number) => void) | null>(null)
export const SeekLineProvider = SeekLineContext.Provider

export type SeekLineProps = {
  role?: 'button'
  tabIndex?: number
  'data-seek'?: ''
  'aria-label'?: string
  onClick?: (e: MouseEvent) => void
  onKeyDown?: (e: KeyboardEvent) => void
}

const NONE: SeekLineProps = {}

/**
 * Returns `(lineIndex, tabStop?) => props` to spread on a rendered lyric line:
 * `<div {...seekLine(i)}>`. Returns no props (plain, non-interactive) in gallery
 * thumbnails (`preview`), for unsynced lyrics, for instrumental gaps, and when the
 * window has nothing to seek. When one line is split over several elements (words,
 * wrapped rows), pass `tabStop = false` for all but one so Tab visits each line once.
 */
export function useSeekLine(
  lyrics: Lyrics,
  preview = false,
): (lineIndex: number, tabStop?: boolean) => SeekLineProps {
  const seek = useContext(SeekLineContext)
  const enabled = !!seek && !preview && lyrics.synced
  return useCallback(
    (i: number, tabStop = true): SeekLineProps => {
      const line = enabled ? lyrics.lines[i] : undefined
      if (!seek || !line || line.gap) return NONE
      const go = () => seek(line.start)
      return {
        role: 'button',
        tabIndex: tabStop ? 0 : -1,
        'data-seek': '',
        'aria-label': `Play from “${line.text}”`,
        onClick: (e) => {
          e.stopPropagation()
          go()
        },
        onKeyDown: (e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return
          // Handled here, so the window-level Space (play/pause) shortcut skips it.
          e.preventDefault()
          e.stopPropagation()
          go()
        },
      }
    },
    [enabled, lyrics, seek],
  )
}
