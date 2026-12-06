import { useCallback, useEffect, useState } from 'react'

/** Window label of the extra lyrics window (must match screens.rs). */
export const SECOND_SCREEN_LABEL = 'screen-2'

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

function currentLabel(): string | null {
  // Same value getCurrentWindow().label reads, without loading the window module up front.
  const internals = (window as { __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string } } } })
    .__TAURI_INTERNALS__
  return internals?.metadata?.currentWindow?.label ?? null
}

/** True inside the second lyrics window (opened with ?screen=2). */
export const isSecondScreen =
  typeof window !== 'undefined' &&
  (new URLSearchParams(window.location.search).get('screen') === '2' || currentLabel() === SECOND_SCREEN_LABEL)

export type MonitorInfo = {
  name: string
  width: number
  height: number
  x: number
  y: number
  scale: number
  primary: boolean
  hasMain: boolean
  hasSecond: boolean
}

export type ScreensInfo = { monitors: MonitorInfo[]; open: boolean; fullscreen: boolean }

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const core = await import('@tauri-apps/api/core')
  return core.invoke<T>(cmd, args)
}

/** `\\.\DISPLAY2` → "Display 2"; anything else is shown as-is. */
export function monitorLabel(m: MonitorInfo, index: number): string {
  const n = m.name.replace(/^\\\\\.\\/, '')
  const display = /^DISPLAY(\d+)$/i.exec(n)
  if (display) return `Display ${display[1]}`
  return n || `Screen ${index + 1}`
}

export const secondScreen = {
  info: () => invoke<ScreensInfo>('screens_info'),
  /** monitor: OS name to fill (borderless fullscreen), or null for a normal window. */
  open: (monitor: string | null) => invoke<void>('open_second_screen', { monitor }),
  close: () => invoke<void>('close_second_screen'),
}

/** Monitors and second-screen state for the "Show on another screen" popover. Call refresh() when it opens. */
export function useSecondScreen() {
  const [info, setInfo] = useState<ScreensInfo | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    if (!isTauri) return
    try {
      setInfo(await secondScreen.info())
      setError(null)
    } catch (err) {
      setError(typeof err === 'string' ? err : 'Could not list your screens.')
    }
  }, [])

  useEffect(() => {
    if (!isTauri) return
    let un: (() => void) | undefined
    let disposed = false
    import('@tauri-apps/api/event')
      .then(({ listen }) => listen<boolean>('second-screen-changed', () => void refresh()))
      .then((u) => (disposed ? u() : (un = u)))
      .catch(console.error)
    return () => {
      disposed = true
      un?.()
    }
  }, [refresh])

  const run = useCallback(
    async (action: () => Promise<void>) => {
      try {
        await action()
        setError(null)
      } catch (err) {
        setError(typeof err === 'string' ? err : 'Something went wrong with the second screen.')
      }
      await refresh()
    },
    [refresh],
  )

  return {
    available: isTauri,
    info,
    error,
    refresh,
    open: (monitor: string | null) => run(() => secondScreen.open(monitor)),
    close: () => run(() => secondScreen.close()),
  }
}
