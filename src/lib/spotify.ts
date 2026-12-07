import { useCallback, useEffect, useState } from 'react'

/**
 * Bridge to the Rust Spotify Web API source (src-tauri/src/spotify.rs): playback on another
 * device, e.g. a phone. All network calls and tokens stay in Rust; the webview only sees
 * track info, a status line and the cover as a data: URL.
 */

/** Must match REDIRECT_URI in spotify.rs. Spotify requires an explicit loopback IP, not "localhost". */
export const SPOTIFY_REDIRECT_URI = 'http://127.0.0.1:43821/callback'

export type RemotePlaying = {
  trackId: string
  title: string
  artist: string
  album: string
  artUrl: string | null
  durationMs: number
  /** Filtered estimate at `updatedAtMs` (Unix ms, same clock as Date.now()), not a raw Spotify sample. */
  positionMs: number
  updatedAtMs: number
  playing: boolean
  device: string | null
  /** Changes when the estimate was reset (track change, play/pause, seek): jump instead of easing. */
  syncEpoch: number
}

export type SpotifyStatus = {
  connected: boolean
  connecting: boolean
  user: string | null
  device: string | null
  error: string | null
  /** The sign-in allows controlling playback (older sign-ins must reconnect). */
  canControl: boolean
  /** A playback command was refused: the account isn't Premium. */
  needsPremium: boolean
  /** The sign-in allows reading the user's playlists (older sign-ins must reconnect). */
  canReadPlaylists: boolean
}

type Art = { key: string; dataUrl: string }

export type SpotifyRemote = {
  /** false outside the desktop app (plain browser during development). */
  available: boolean
  status: SpotifyStatus
  now: RemotePlaying | null
  art: Art | null
  connect: (clientId: string) => Promise<void>
  cancel: () => Promise<void>
  disconnect: () => Promise<void>
}

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

const idle: SpotifyStatus = {
  connected: false,
  connecting: false,
  user: null,
  device: null,
  error: null,
  canControl: false,
  needsPremium: false,
  canReadPlaylists: false,
}

/** Spotify Client IDs are 32 hex characters. */
export const isValidClientId = (s: string) => /^[0-9a-z]{32}$/i.test(s.trim())

export function useSpotify(): SpotifyRemote {
  const [status, setStatus] = useState<SpotifyStatus>(idle)
  const [now, setNow] = useState<RemotePlaying | null>(null)
  const [art, setArt] = useState<Art | null>(null)

  useEffect(() => {
    if (!isTauri) return
    let disposed = false
    const unlisten: (() => void)[] = []
    ;(async () => {
      const { invoke } = await import('@tauri-apps/api/core')
      const { listen } = await import('@tauri-apps/api/event')
      const us = await Promise.all([
        listen<SpotifyStatus>('spotify-status', (e) => setStatus(e.payload)),
        listen<RemotePlaying | null>('remote-playing', (e) => setNow(e.payload)),
        listen<Art>('remote-art', (e) => setArt(e.payload)),
      ])
      if (disposed) return us.forEach((u) => u())
      unlisten.push(...us)
      const snap = await invoke<{ status: SpotifyStatus; now: RemotePlaying | null; art: Art | null }>('spotify_snapshot')
      if (!disposed) {
        setStatus(snap.status)
        setNow(snap.now)
        setArt(snap.art)
      }
    })().catch((err) => console.error('spotify bridge failed', err))
    return () => {
      disposed = true
      unlisten.forEach((u) => u())
    }
  }, [])

  const connect = useCallback(async (clientId: string) => {
    if (!isTauri) return
    const { invoke } = await import('@tauri-apps/api/core')
    try {
      await invoke('spotify_connect', { clientId: clientId.trim() })
    } catch (err) {
      // Rust also reports failures through `spotify-status`; this covers input errors it rejects early.
      setStatus((s) => ({ ...s, connecting: false, error: typeof err === 'string' ? err : 'Could not connect to Spotify.' }))
    }
  }, [])

  const cancel = useCallback(async () => {
    if (!isTauri) return
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('spotify_cancel_connect').catch(console.error)
  }, [])

  const disconnect = useCallback(async () => {
    if (!isTauri) return
    const { invoke } = await import('@tauri-apps/api/core')
    try {
      await invoke('spotify_disconnect')
    } catch (err) {
      setStatus((s) => ({ ...s, error: typeof err === 'string' ? err : 'Could not disconnect.' }))
    }
  }, [])

  return { available: isTauri, status, now, art, connect, cancel, disconnect }
}
