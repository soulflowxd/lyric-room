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

/**
 * Players often report "Artist A, Artist B". LRCLIB may index the song under any of them
 * (a Bollywood song can be filed under the composer or the singer), so each one gets a try.
 */
const artistsOf = (a: string) => [
  ...new Set(
    a
      // "&" and "/" only with spaces around them, so "AC/DC" stays one name.
      .split(/,|\s&\s|\s\/\s| feat\.? | ft\.? /i)
      .map((x) => x.trim())
      .filter(Boolean),
  ),
]

/** Strip suffixes like " - Remastered 2011", " (feat. X)" or ' (From "Film")' that rarely match the database. */
const cleanTitle = (t: string) =>
  t
    .replace(/\s+-\s+(.*(remaster|version|edit|mix|live|mono|stereo).*)$/i, '')
    .replace(/\s*\((feat|ft|with)\.?[^)]*\)/i, '')
    .replace(/\s*[-(]\s*from\s+["\u201C][^"\u201D]*["\u201D]\s*\)?/i, '')
    .trim()

/** At most this many artists are tried, so a long credit list can't fire a burst of requests. */
const MAX_ARTISTS = 3

export async function lookup(track: Track, signal: AbortSignal): Promise<LyricsResult> {
  const secs = Math.round(track.durationMs / 1000)
  // Some uploads wrongly mark a sung song as instrumental (often under the composer's name).
  // Only believe "instrumental" when no other upload of the same song has lyrics.
  let instrumental = false
  // The first request's failure is the lookup's failure (offline, outage). Extra requests
  // failing later must not throw away what was already found.
  let failure: unknown = null
  const extra = async <T,>(url: string): Promise<T | null> => {
    try {
      return await getJson<T>(url, signal)
    } catch (err) {
      if (signal.aborted) throw err
      failure ??= err
      return null
    }
  }

  const artists = artistsOf(track.artist).slice(0, MAX_ARTISTS)
  const attempts = [{ t: track.title, a: track.artist }, ...artists.map((a) => ({ t: cleanTitle(track.title), a }))]
  const tried = new Set<string>()
  for (const { t, a } of attempts) {
    const id = t + '\u001f' + a
    if (tried.has(id)) continue
    const first = tried.size === 0
    tried.add(id)
    const q = new URLSearchParams({ track_name: t, artist_name: a })
    if (track.album) q.set('album_name', track.album)
    if (secs > 0) q.set('duration', String(secs))
    // Extra attempts only ask LRCLIB's own database, not the outside sources it checks on a miss.
    const rec = first
      ? await getJson<LrclibRecord>(API + '/get?' + q, signal)
      : await extra<LrclibRecord>(API + '/get-cached?' + q)
    if (!rec) continue
    const r = fromRecord(rec, track.durationMs)
    if (r.status === 'ok') return r
    if (r.status === 'instrumental') instrumental = true
  }

  // Fuzzy search fallback, per artist, then free text ("title artist") for odd artist/title splits.
  const list: LrclibRecord[] = []
  for (const a of artists) {
    const q = new URLSearchParams({ track_name: cleanTitle(track.title), artist_name: a })
    list.push(...((await extra<LrclibRecord[]>(API + '/search?' + q)) ?? []))
  }
  const hasLyrics = (r: LrclibRecord) => !r.instrumental && Boolean(r.syncedLyrics?.trim() || r.plainLyrics?.trim())
  if (!list.some(hasLyrics)) {
    const q2 = new URLSearchParams({ q: cleanTitle(track.title) + ' ' + (artists[0] ?? '') })
    list.push(...((await extra<LrclibRecord[]>(API + '/search?' + q2)) ?? []))
  }
  const want = cleanTitle(track.title).toLowerCase()
  const credited = new Set(artists.map((a) => a.toLowerCase()))
  const sameTitle = (r: LrclibRecord) => cleanTitle(r.trackName).toLowerCase() === want
  const sameSong = (r: LrclibRecord) => sameTitle(r) && artistsOf(r.artistName).some((a) => credited.has(a.toLowerCase()))
  // Popular songs have many uploads with slightly different lengths (radio edit, single, album...).
  // Prefer the same title, then the synced version closest in length, within 20s.
  const diff = (r: LrclibRecord) => (secs > 0 && r.duration ? Math.abs(r.duration - secs) : 0)
  const candidates = list
    .filter((r) => diff(r) <= 20)
    .sort((a, b) => Number(sameTitle(b)) - Number(sameTitle(a)) || diff(a) - diff(b))
  if (candidates.some((r) => r.instrumental)) instrumental = true
  // Once an upload says "instrumental", only lyrics for the very same song (same title and a
  // credited artist) can overrule it, so a real instrumental never borrows another song's words.
  const allowed = (r: LrclibRecord) => hasLyrics(r) && (!instrumental || sameSong(r))
  const best = candidates.find((r) => allowed(r) && r.syncedLyrics?.trim()) ?? candidates.find(allowed)
  if (best) return fromRecord(best, track.durationMs)
  if (instrumental) return { status: 'instrumental' }
  if (failure) throw failure
  return { status: 'missing' }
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
