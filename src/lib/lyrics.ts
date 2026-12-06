import { useEffect, useState } from 'react'
import { demoLyrics, demoTrack } from './demo'
import { parseLrc, plainLyrics } from './lrc'
import type { Lyrics, Track } from './types'

/**
 * Lyrics come from LRCLIB (https://lrclib.net), a free, open lyrics database.
 * Only the track title, artist, album and duration are sent.
 */
const API = 'https://lrclib.net/api'

type LrclibRecord = {
  trackName: string
  artistName: string
  duration: number
  instrumental: boolean
  plainLyrics: string | null
  syncedLyrics: string | null
}

export type LyricsResult =
  | { status: 'loading' }
  | { status: 'ok'; lyrics: Lyrics }
  | { status: 'instrumental' }
  | { status: 'missing' }
  | { status: 'error'; message: string }

const cache = new Map<string, LyricsResult>()

function fromRecord(r: LrclibRecord, durationMs: number): LyricsResult {
  if (r.instrumental) return { status: 'instrumental' }
  if (r.syncedLyrics?.trim()) return { status: 'ok', lyrics: parseLrc(r.syncedLyrics, durationMs) }
  if (r.plainLyrics?.trim()) return { status: 'ok', lyrics: plainLyrics(r.plainLyrics) }
  return { status: 'missing' }
}

async function getJson<T>(url: string, signal: AbortSignal): Promise<T | null> {
  // Give up after 10s so a dropped connection doesn't leave lyrics "loading" forever.
  const res = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) })
  // 404 = not in the database; 400 = query LRCLIB can't use (e.g. empty artist). Both mean "no lyrics", not an outage.
  if (res.status === 404 || res.status === 400) return null
  if (!res.ok) throw new Error(`LRCLIB ${res.status}`)
  return (await res.json()) as T
}

/** Players often report "Artist A, Artist B"; LRCLIB usually indexes the primary artist. */
const primaryArtist = (a: string) => a.split(/,|&| feat\.? | ft\.? /i)[0].trim()

/** Strip suffixes like " - Remastered 2011" or " (feat. X)" that rarely match the database. */
const cleanTitle = (t: string) =>
  t
    .replace(/\s+-\s+(.*(remaster|version|edit|mix|live|mono|stereo).*)$/i, '')
    .replace(/\s*\((feat|ft|with)\.?[^)]*\)/i, '')
    .trim()

async function lookup(track: Track, signal: AbortSignal): Promise<LyricsResult> {
  const secs = Math.round(track.durationMs / 1000)
  const attempts = [
    { t: track.title, a: track.artist },
    { t: cleanTitle(track.title), a: primaryArtist(track.artist) },
  ]
  for (const { t, a } of attempts) {
    const q = new URLSearchParams({ track_name: t, artist_name: a })
    if (track.album) q.set('album_name', track.album)
    if (secs > 0) q.set('duration', String(secs))
    const rec = await getJson<LrclibRecord>(`${API}/get?${q}`, signal)
    if (rec) {
      const r = fromRecord(rec, track.durationMs)
      if (r.status !== 'missing') return r
    }
  }

  // Fuzzy search fallback: prefer synced results with a close duration.
  const q = new URLSearchParams({ track_name: cleanTitle(track.title), artist_name: primaryArtist(track.artist) })
  let list = (await getJson<LrclibRecord[]>(`${API}/search?${q}`, signal)) ?? []
  if (!list.length) {
    // Broader free-text search ("title artist") catches odd artist/title splits.
    const q2 = new URLSearchParams({ q: `${cleanTitle(track.title)} ${primaryArtist(track.artist)}` })
    list = (await getJson<LrclibRecord[]>(`${API}/search?${q2}`, signal)) ?? []
  }
  const want = cleanTitle(track.title).toLowerCase()
  // Popular songs have many uploads with slightly different lengths (radio edit, single, album...).
  // Prefer the same title, then the synced version closest in length, within 20s.
  const diff = (r: LrclibRecord) => (secs > 0 && r.duration ? Math.abs(r.duration - secs) : 0)
  const candidates = list
    .filter((r) => diff(r) <= 20)
    .sort(
      (a, b) =>
        Number(cleanTitle(b.trackName).toLowerCase() === want) - Number(cleanTitle(a.trackName).toLowerCase() === want) ||
        diff(a) - diff(b),
    )
  const best =
    candidates.find((r) => r.syncedLyrics) ?? candidates.find((r) => r.plainLyrics || r.instrumental)
  return best ? fromRecord(best, track.durationMs) : { status: 'missing' }
}

/** Ads and podcasts-without-artist have nothing to look up, and fuzzy search would match a random song. */
const unlookupable = (t: Track) =>
  !t.artist.trim() || /^(advertisement|spotify)$/i.test(t.title.trim())

const RETRY_MS = [3000, 10000]

export function useLyrics(track: Track): LyricsResult {
  // Only the built-in fallback song has bundled lyrics; the demo's sample song is looked up like any other.
  const isDemo = track.id === demoTrack.id
  const key = `${track.title}\u001f${track.artist}\u001f${Math.round(track.durationMs / 1000)}`
  const [result, setResult] = useState<{ key: string; value: LyricsResult }>({ key: '', value: { status: 'loading' } })

  const [attempt, setAttempt] = useState(0)
  useEffect(() => setAttempt(0), [key])

  useEffect(() => {
    if (isDemo) return
    if (unlookupable(track)) {
      setResult({ key, value: { status: 'missing' } })
      return
    }
    // Duration 0 = player still switching tracks; wait for real metadata.
    if (track.durationMs <= 0) return
    const hit = cache.get(key)
    if (hit) {
      setResult({ key, value: hit })
      return
    }
    const ctrl = new AbortController()
    lookup(track, ctrl.signal)
      .then((value) => {
        cache.set(key, value)
        setResult({ key, value })
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        // Errors are not cached; retry a couple of times before showing the error.
        const wait = RETRY_MS[attempt]
        if (wait !== undefined) {
          retry = window.setTimeout(() => setAttempt((a) => a + 1), wait)
          return
        }
        setResult({ key, value: { status: 'error', message: err instanceof Error ? err.message : 'Lookup failed' } })
      })
    let retry = 0
    return () => {
      ctrl.abort()
      clearTimeout(retry)
    }
    // track fields are captured by key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, isDemo, attempt])

  if (isDemo) return { status: 'ok', lyrics: demoLyrics }
  return result.key === key ? result.value : { status: 'loading' }
}
